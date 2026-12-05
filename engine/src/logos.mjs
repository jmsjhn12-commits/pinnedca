// Token logos: find an image for a contract, check it really is a raster image, keep a copy on disk.
// Untrusted input end to end: URLs come from launch calldata and IPFS JSON written by whoever launched the token,
// so we only fetch http(s)/ipfs URLs on public hosts, never follow redirects to private ranges, refuse SVG
// (script inside SVG), cap sizes, and serve the bytes with our own content type and nosniff.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { safeFetch } from "./safe-net.mjs";
import sharp from "sharp";
import { toFunctionSelector, decodeAbiParameters, getAddress } from "viem";

// Where each launchpad keeps the logo on the token contract (research 2026-12-05, verified on sample tokens).
// image: the string is the image; meta: the string is a JSON document with an image field.
const GETTERS = {
  logo: { sel: toFunctionSelector("logo()"), kind: "image" },
  logoURI: { sel: toFunctionSelector("logoURI()"), kind: "image" },
  imageUrl: { sel: toFunctionSelector("imageUrl()"), kind: "image" },
  tokenURI: { sel: toFunctionSelector("tokenURI()"), kind: "meta" },
  metaURI: { sel: toFunctionSelector("metaURI()"), kind: "meta" },
  metadataURI: { sel: toFunctionSelector("metadataURI()"), kind: "meta" },
};
const BY_PAD = {
  "pons-v3": ["logo"], "pons-v2": ["logo"], "pons-v2-archived": ["logo"], "pons-v1": ["logo"], "pons-v1-legacy": ["logo"], "pons-v1-proxy": ["logo"], noxa: ["logo"],
  doppler: ["tokenURI"], trench: ["tokenURI"], "pools-trade": ["tokenURI"], flap: ["metaURI"], bow: ["logoURI", "tokenURI"], clanker: ["imageUrl"], bags: ["metadataURI"],
};
const ALL = Object.keys(GETTERS);

const MAX_IMG = 4_000_000, MAX_JSON = 200_000, SIZE = 128;
// ipfs.io and dweb.link answer 429 to servers since the move to service-worker gateways (Dec 2026)
// measured Dec 2026: filebase 25-560ms, 4everland ~370ms, pinata 4-7s; ipfs.io/dweb.link refuse servers (429)
const GATEWAYS = (process.env.IPFS_GATEWAYS || "https://ipfs.filebase.io/ipfs/,https://4everland.io/ipfs/,https://gateway.pinata.cloud/ipfs/").split(",");
const MAGIC = [
  { type: "image/png", ext: "png", test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: "image/gif", ext: "gif", test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 },
  { type: "image/webp", ext: "webp", test: (b) => b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
];
const sniff = (b) => (b && b.length > 12 ? MAGIC.find((m) => m.test(b)) || null : null);

// refuse loopback, private, link-local and metadata addresses written as literals; hostnames are checked by name
function publicUrl(u) {
  let url; try { url = new URL(u); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const h = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return null;
  if (isIP(h)) {
    if (isIP(h) === 6) return null;
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) return null;
  }
  return url.toString();
}
// every address a hostname resolves to must be public (blocks private ranges reached through DNS names)
function privateAddr(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase(), m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (m) return privateAddr(m[1]);
    return /^(::1?$|fc|fd|fe[89ab]|ff|64:ff9b|2001:db8|::ffff:)/.test(v);
  }
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.)/.test(ip);
}
async function publicHost(url) {
  const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(h) ? [{ address: h }] : await lookup(h, { all: true });
  if (!addrs.length || addrs.some((a) => privateAddr(a.address))) throw new Error("private host");
}
// hosts whose images are only served to browsers (bot walls): the browser may load them directly
const BROWSER_ONLY_HOSTS = /(^|\.)gmgn\.ai$/i;
// a CID (v0 Qm… or v1 base32 b…) plus an optional plain path; anything else is not fetched
const cidOf = (u) => {
  const m = /^ipfs:\/\/(?:ipfs\/)?(.+)$/i.exec(u) || /\/ipfs\/(.+)$/i.exec(u) || /^((?:Qm|b)[A-Za-z0-9]{40,100}(?:\/.*)?)$/.exec(u);
  return m && /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})(\/[\w.\-\/]{0,200})?$/.test(m[1]) ? m[1] : null;
};

export function makeLogos({ db, dir, rpc = null, log = () => {}, fetchImpl = safeFetch, resolvers = [] }) {
  db.exec(`CREATE TABLE IF NOT EXISTS logos (address TEXT PRIMARY KEY, file TEXT, type TEXT, src TEXT, at INTEGER NOT NULL)`);
  if (!db.prepare("PRAGMA table_info(logos)").all().some((c) => c.name === "hash")) db.exec("ALTER TABLE logos ADD COLUMN hash TEXT");
  const get = db.prepare("SELECT file, type, src, at FROM logos WHERE address = ?");
  const setHash = db.prepare("UPDATE logos SET hash = ? WHERE address = ?");
  const put = db.prepare("INSERT INTO logos (address, file, type, src, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(address) DO UPDATE SET file = excluded.file, type = excluded.type, src = excluded.src, at = excluded.at");
  const getOff = db.prepare("SELECT logo FROM official WHERE address = ?");
  const getSoc = db.prepare("SELECT json FROM socials WHERE address = ?");
  const getTok = db.prepare("SELECT launchpad FROM tokens WHERE address = ?");
  const ready = mkdir(dir, { recursive: true });
  const inflight = new Map();
  let running = 0; const queue = [];
  const slot = async () => { if (running >= 4) await new Promise((r) => queue.push(r)); running++; };
  const free = () => { running--; queue.shift()?.(); };

  async function fetchCapped(url, max, timeout = 7000) {
    // redirects are followed by hand so every hop is checked before anything is sent to it
    let r, u = url;
    for (let hop = 0; ; hop++) {
      if (!publicUrl(u)) throw new Error("not a public url");
      if (fetchImpl === fetch) await publicHost(u);
      r = await fetchImpl(u, { signal: AbortSignal.timeout(timeout), redirect: "manual", headers: { accept: "image/*,application/json;q=0.9" }, maxBytes: max });
      const loc = r.status >= 300 && r.status < 400 && r.headers.get("location");
      if (!loc) break;
      if (hop >= 3) throw new Error("too many redirects");
      u = new URL(loc, u).toString();
    }
    if (!r.ok) throw Object.assign(new Error(`http ${r.status}`), { status: r.status });
    if (Number(r.headers.get("content-length") || 0) > max) throw new Error("too large");
    const reader = r.body.getReader(); const parts = []; let n = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      n += value.length; if (n > max) { reader.cancel().catch(() => {}); throw new Error("too large"); }
      parts.push(value);
    }
    return Buffer.concat(parts.map((p) => Buffer.from(p)));
  }
  // an ipfs:// or gateway URL is tried on several gateways; anything else as given
  async function fetchAny(u, max) {
    const d = /^data:([\w/+.-]*)(;base64)?,(.*)$/s.exec(u);
    if (d) { const b = d[2] ? Buffer.from(d[3], "base64") : Buffer.from(decodeURIComponent(d[3])); if (b.length > max) throw new Error("too large"); return b; }
    const cid = cidOf(u);
    const urls = cid ? GATEWAYS.map((g) => g + cid) : [publicUrl(u)].filter(Boolean);
    let last;
    for (const x of urls) { try { return await fetchCapped(x, max); } catch (e) { last = e; } }
    throw last || new Error("no usable url");
  }

  // only a rate limit or a gateway/server error is temporary; a timeout or refused connection means the host is gone
  const transientErr = (e) => e?.status === 429 || (e?.status >= 500 && e?.status !== 501);
  // a string read from a token or a launch: an image URL, or a JSON document that names the image
  async function imageFrom(u, ctx) {
    if (!u) return null;
    try {
      const raw = await fetchAny(u, MAX_IMG);
      if (sniff(raw)) return u;
      if (raw.length > MAX_JSON) return null;
      const j = JSON.parse(raw.toString("utf8"));
      const img = [j.image, j.image_hash, j.imageUrl, j.image_url, j.logo, j.icon].find((x) => typeof x === "string" && x);
      return img || null;
    } catch (e) { if (ctx && transientErr(e) && !/too large|no usable|JSON/.test(e.message)) ctx.transient = true; return null; }
  }
  async function onchain(address, ctx) {
    if (!rpc) return [];
    const names = BY_PAD[getTok.get(address)?.launchpad] || ALL;
    const out = [];
    for (const n of names) {
      const raw = await rpc.call("eth_call", [{ to: address, data: GETTERS[n].sel }, "latest"]).catch((e) => {
        if (!/revert|execution|invalid opcode|out of gas/i.test(String(e?.message))) ctx.transient = true; // the call never ran
        return null;
      });
      if (!raw || raw.length < 130) continue;
      let str; try { [str] = decodeAbiParameters([{ type: "string" }], raw); } catch { continue; }
      str = String(str || "").trim(); if (!str || str.length > 20_000) continue;
      out.push({ value: str, kind: GETTERS[n].kind });
      if (out.length && names !== ALL) break;
    }
    return out;
  }
  // candidate image URLs, best first
  async function candidates(address, ctx) {
    const out = [];
    const off = getOff.get(address); if (off?.logo) out.push(off.logo);
    for (const g of await onchain(address, ctx)) {
      const img = g.kind === "image" ? g.value : await imageFrom(g.value, ctx);
      if (img) out.push(img);
    }
    if (!out.length) {
      // launch calldata (lift.fun, Virtuals, hood.fun, klik keep the link only there); a resolver fills the socials row
      for (const r of resolvers) { try { const u = await r(address); if (u) out.push(u); } catch { /* next */ } }
      const soc = getSoc.get(address); const s = soc ? JSON.parse(soc.json) : null;
      if (s?.image) out.push(s.image);
      for (const u of [s?.metadataUri, /\/metadata\//i.test(s?.website || "") ? s.website : null]) { const img = await imageFrom(u, ctx); if (img) out.push(img); }
    }
    if (!out.length) {
      // stock tokens and a few listed ones; then a DexScreener profile when the project paid for one
      try { out.push(`https://assets-cdn.trustwallet.com/blockchains/robinhoodchain/assets/${getAddress(address)}/logo.png`); } catch { /* bad address */ }
      out.push(`https://dd.dexscreener.com/ds-data/tokens/robinhood/${address}.png`);
    }
    return [...new Set(out)];
  }

  async function resolve(address) {
    await slot();
    try {
      let walled = null; const ctx = { transient: false };
      for (const u of await candidates(address, ctx)) {
        try {
          const buf = await fetchAny(u, MAX_IMG);
          if (!sniff(buf)) continue;
          const out = await sharp(buf, { animated: false, limitInputPixels: 40_000_000 }).resize(SIZE, SIZE, { fit: "cover" }).webp({ quality: 82 }).toBuffer();
          const file = `${address}.webp`;
          await ready; await writeFile(join(dir, file), out);
          put.run(address, file, "image/webp", u.slice(0, 300), Date.now());
          await storeHash(address, out).catch(() => {});
          return { file, type: "image/webp" };
        } catch (e) {
          if (!walled && (e.status === 403 || e.status === 401) && /^https:\/\//.test(u) && publicUrl(u) && BROWSER_ONLY_HOSTS.test(new URL(u).hostname)) walled = u;
          // the token's own image failed for a reason that says nothing about it: retry soon, not in 6h
          else if (transientErr(e) && !/too large|no usable/.test(e.message) && !/trustwallet|dexscreener/.test(u)) ctx.transient = true;
        }
      }
      if (walled) { put.run(address, null, "remote", walled.slice(0, 500), Date.now()); return { remote: walled }; }
      // "no logo" is cached for 6h; after a transient failure only for ~2 minutes
      put.run(address, null, null, null, ctx.transient ? Date.now() - RETRY_MS + 120_000 : Date.now());
      return null;
    } finally { free(); }
  }

  const RETRY_MS = 6 * 3600_000; // a token with no logo is asked again after 6h (creators add metadata late)
  async function logo(address) {
    address = address.toLowerCase();
    if (!getTok.get(address)) return null; // only indexed tokens: arbitrary addresses would fill the queue and the table
    const hit = get.get(address);
    // a browser-only image is re-checked daily, and only ever points at an allowed host
    const remoteOk = hit?.type === "remote" && Date.now() - hit.at < 24 * 3600_000 && (() => { try { return BROWSER_ONLY_HOSTS.test(new URL(hit.src).hostname); } catch { return false; } })();
    if (hit && (hit.file || remoteOk || (hit.type !== "remote" && Date.now() - hit.at < RETRY_MS))) {
      if (hit.type === "remote") return { remote: hit.src };
      if (!hit.file) return null;
      try { return { data: await readFile(join(dir, hit.file)), type: hit.type }; } catch { /* file lost: resolve again */ }
    }
    if (!inflight.has(address)) inflight.set(address, resolve(address).finally(() => inflight.delete(address)));
    const r = await inflight.get(address);
    if (r?.remote) return { remote: r.remote };
    return r ? { data: await readFile(join(dir, r.file)), type: r.type } : null;
  }
  // ---- picture reuse: a 64-bit difference hash of each stored logo; near-equal hashes are the same picture ----
  const hashes = new Map(); // address -> BigInt
  for (const r of db.prepare("SELECT address, hash FROM logos WHERE hash IS NOT NULL AND hash <> ''").all()) hashes.set(r.address, BigInt("0x" + r.hash));
  async function storeHash(address, buf) {
    const h = await dHash(buf);
    setHash.run(h == null ? "" : h.toString(16).padStart(16, "0"), address);
    if (h != null) hashes.set(address, h); else hashes.delete(address);
  }
  // logos stored before hashing existed, a batch at a time
  const unhashed = db.prepare("SELECT address, file FROM logos WHERE file IS NOT NULL AND hash IS NULL LIMIT ?");
  async function hashPending(limit = 200) {
    let n = 0;
    for (const r of unhashed.all(limit)) {
      try { await storeHash(r.address, await readFile(join(dir, r.file))); } catch { setHash.run("", r.address); }
      n++;
    }
    return n;
  }
  // every other token whose stored logo is the same picture (Hamming distance <= 4 of 64 bits)
  function samePicture(address, max = 4) {
    const h = hashes.get(address.toLowerCase());
    if (h == null) return null;
    const out = [];
    for (const [a, o] of hashes) if (a !== address.toLowerCase() && popcount(h ^ o) <= max) out.push(a);
    return out;
  }
  return { logo, sniff, publicUrl, hashPending, samePicture, hashCount: () => hashes.size };
}

function popcount(x) { let n = 0; while (x) { x &= x - 1n; n++; } return n; }
// dHash: 9x8 grey thumbnail, one bit per "left pixel brighter than right". Flat or near-flat images say nothing: null.
export async function dHash(buf) {
  const px = await sharp(buf).greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let h = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h = (h << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  const bits = popcount(h);
  return bits < 6 || bits > 58 ? null : h;
}
export { sniff, publicUrl };
