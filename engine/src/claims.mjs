// Tier 1 claims: a token becomes "official" for its ticker only with BOTH
//   1. an EIP-712 signature from the wallet that created it (launch event / launch tx) or its owner(), and
//   2. a public proof: a post from the project's X account (CA + code), or /.well-known/pinnedca.json on its website.
// Being first to deploy is never proof: decoy contracts are deployed before the real CA is announced.
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config, CHAIN_ID } from "./config.mjs";
import { tx } from "./db.mjs";
import { safeFetch } from "./safe-net.mjs";
import { keccak256, stringToHex } from "viem";

// binds signatures to this deployment, so a signature made for staging can't be replayed on production
export const domainSalt = () => keccak256(stringToHex(`${config.productName}|${config.siteUrl}`));

export const STATEMENT = "I control the wallet that created this token and declare this contract the official one for its ticker on Robinhood Chain.";

// JSON form (numbers as strings, for wallets); forVerify() turns them into bigint for viem.
export function forVerify(td) {
  return { ...td, message: { ...td.message, issuedAt: BigInt(td.message.issuedAt), expiry: BigInt(td.message.expiry) } };
}

export function typedData(c) {
  return {
    domain: { name: config.productName, version: "1", chainId: CHAIN_ID, salt: domainSalt() },
    types: {
      Claim: [
        { name: "token", type: "address" }, { name: "claimant", type: "address" },
        { name: "xHandle", type: "string" }, { name: "website", type: "string" },
        { name: "code", type: "string" }, { name: "issuedAt", type: "uint256" }, { name: "expiry", type: "uint256" },
        { name: "statement", type: "string" },
      ],
    },
    primaryType: "Claim",
    message: {
      token: c.token, claimant: c.signer, xHandle: c.x_handle || "", website: c.website || "", code: c.code,
      issuedAt: String(c.issued), expiry: String(c.expiry), statement: STATEMENT,
    },
  };
}

export const normHandle = (h) => (h ? String(h).trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "").replace(/[/?#].*$/, "").toLowerCase() : "");
export function normWebsite(w) {
  if (!w) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(w) ? w : `https://${w}`);
    return u.hostname.toLowerCase();
  } catch { return ""; }
}
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function privateIp(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(?:0:)?(.+)$/.exec(v);
    if (mapped) {
      if (isIP(mapped[1]) === 4) return privateIp(mapped[1]);
      const h = mapped[1].split(":"); // hex form ::ffff:7f00:1
      if (h.length === 2) { const n = parseInt(h[0], 16), m = parseInt(h[1], 16); return privateIp(`${n >> 8}.${n & 255}.${m >> 8}.${m & 255}`); }
      return true;
    }
    return /^(::1?$|fc|fd|fe[89ab]|ff|64:ff9b|2001:db8|::)/.test(v);
  }
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.)/.test(ip);
}

// Fetch only public https hosts, no redirects, small bodies (the URL comes from a user).
export async function safeFetchJson(url, fetchImpl = safeFetch) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.port || isIP(u.hostname) || !u.hostname.includes(".") || /localhost$/i.test(u.hostname)) throw new Error("website must be a public https domain");
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error("website resolves to a private address");
  let r;
  try { r = await fetchImpl(u.toString(), { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" }, maxBytes: 65_536 }); }
  catch (e) { throw Object.assign(new Error(e?.code === "EPRIVATE" ? "website resolves to a private address" : /large/.test(e?.message) ? "file too large" : "website unreachable"), { unreachable: e?.code !== "EPRIVATE" }); }
  if (!r.ok) throw Object.assign(new Error(`website answered HTTP ${r.status}`), { unreachable: r.status >= 500 || r.status === 429 });
  if (Number(r.headers.get("content-length") || 0) > 65_536) throw new Error("file too large");
  const reader = r.body.getReader(); const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n += value.length; if (n > 65_536) { reader.cancel().catch(() => {}); throw new Error("file too large"); }
    parts.push(Buffer.from(value));
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); }
  catch { throw new Error("pinnedca.json is not valid JSON"); }
}

export function makeClaims(ctx) {
  const { db, rpc, verifier, fetch: fetchImpl = fetch, now = () => Date.now(), dnsSafe = safeFetchJson, log: say = () => {} } = ctx;
  const pendingMs = (ctx.pendingSec ?? config.pendingSec) * 1000;
  const relayerThreshold = ctx.relayerThreshold ?? config.relayerThreshold;
  const get = db.prepare("SELECT * FROM claims WHERE id = ?");
  const tokenRow = db.prepare("SELECT * FROM tokens WHERE address = ?");
  const setStatus = db.prepare("UPDATE claims SET status = ?, reason = ?, updated = ? WHERE id = ?");
  const log = db.prepare("INSERT INTO changelog (ts, action, address, symbol, detail) VALUES (?, ?, ?, ?, ?)");

  const view = (c) => c && ({
    id: c.id, token: c.token, signer: c.signer, role: c.role, x: c.x_handle, website: c.website, code: c.code,
    expiry: c.expiry, xVerified: !!c.x_ok, xUrl: c.x_url, websiteVerified: !!c.web_ok, status: c.status, reason: c.reason,
    effective: c.effective || null,
    typedData: typedData(c),
  });

  // Only launches the chain has marked "safe" can be claimed: a reorg could otherwise swap the contract under a claim.
  async function safeBlock() {
    const b = await rpc.call("eth_getBlockByNumber", ["safe", false]).catch(() => null);
    return b?.number ? parseInt(b.number, 16) : null;
  }

  async function start({ token, claimant, xHandle, website }) {
    if (!ADDR.test(token || "")) throw new Error("token must be a 0x address");
    if (!ADDR.test(claimant || "")) throw new Error("claimant must be a 0x address");
    const t = tokenRow.get(token.toLowerCase());
    if (!t) throw new Error("token is not indexed (only launchpad tokens can be claimed for now)");
    if (t.meta !== 1) throw new Error("token metadata not read yet; try again in a minute");
    if (db.prepare("SELECT 1 FROM official WHERE address = ?").get(t.address)) throw new Error("this contract is already official");
    if (db.prepare("SELECT 1 FROM claims WHERE token = ? AND status = 'pending'").get(t.address)) throw new Error("a claim for this contract is already in its public waiting period");
    const safe = await safeBlock();
    if (safe != null && t.block > safe) throw new Error("this launch is only minutes old; claims open once the chain marks its block safe (about 15 minutes)");
    const h = normHandle(xHandle), w = normWebsite(website);
    if (!h && !w) throw new Error("give the project's X handle or website (used for the public proof)");
    if (h && !/^[a-z0-9_]{1,15}$/.test(h)) throw new Error("X handle looks invalid");
    const id = randomBytes(9).toString("base64url");
    const code = "PCA-" + randomBytes(3).toString("hex").toUpperCase();
    const issued = Math.floor(now() / 1000), expiry = issued + config.claimTtlSec;
    db.prepare(`INSERT INTO claims (id, token, signer, x_handle, website, code, issued, expiry, status, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?)`).run(id, t.address, claimant.toLowerCase(), h || null, w || null, code, issued, expiry, now(), now());
    return view(get.get(id));
  }

  // Who may claim: the creator recorded by the launchpad (event or launch tx sender) or the token's owner().
  // A "creator" that launched many tokens is a shared launcher or relayer key, not one project's wallet:
  // letting it sign would let one key claim every token it relayed.
  const launchedBy = db.prepare("SELECT COUNT(*) n FROM tokens WHERE creator = ?");
  async function authorities(t) {
    const out = [];
    let creator = t.creator;
    if (!creator && t.tx) {
      const txn = await rpc.call("eth_getTransactionByHash", [t.tx]).catch(() => null);
      if (txn?.from) creator = txn.from.toLowerCase();
    }
    if (creator && launchedBy.get(creator).n <= relayerThreshold) {
      // tokens.creator is empty for launchpads where the creator is tx.from, so the count above can miss a relayer;
      // a wallet with thousands of sent transactions is a bot or a shared launcher, not one project's deployer
      const nonce = t.creator ? 0 : Number(await rpc.call("eth_getTransactionCount", [creator, "latest"]).catch(() => "0x0"));
      if (nonce <= 1500) out.push({ role: "creator", address: creator });
    }
    const own = await rpc.call("eth_call", [{ to: t.address, data: "0x8da5cb5b" }, "latest"]).catch(() => null);
    if (own && own.length >= 66) {
      const a = "0x" + own.slice(26, 66).toLowerCase();
      if (!/^0x0{40}$/.test(a) && launchedBy.get(a).n <= relayerThreshold) {
        const nonce = Number(await rpc.call("eth_getTransactionCount", [a, "latest"]).catch(() => "0x0"));
        if (nonce <= 1500) out.push({ role: "owner", address: a });
      }
    }
    return out;
  }

  async function sign(id, signature) {
    const c = get.get(id);
    if (!c) throw new Error("claim not found");
    if (c.status !== "started") throw new Error(`claim is ${c.status}`);
    if (Math.floor(now() / 1000) > c.expiry) { setStatus.run("rejected", "expired before signing", now(), id); throw new Error("claim expired; start again"); }
    if (!/^0x[0-9a-fA-F]+$/.test(signature || "")) throw new Error("signature must be hex");
    const ok = await Promise.resolve().then(() => verifier({ address: c.signer, ...forVerify(typedData(c)), signature })).catch(() => false);
    if (!ok) throw new Error("signature does not match the claimant wallet");
    const t = tokenRow.get(c.token);
    const auth = (await authorities(t)).find((a) => a.address === c.signer);
    if (!auth) {
      const n = launchedBy.get(c.signer).n;
      const why = n > relayerThreshold ? `this wallet launched ${n} tokens, so it looks like a shared launcher, not a project wallet; ask for a manual review` : "this wallet is not the creator or owner of the token";
      setStatus.run("rejected", why, now(), id);
      throw new Error(why);
    }
    db.prepare("UPDATE claims SET signature = ?, role = ?, status = 'signed', updated = ? WHERE id = ?").run(signature, auth.role, now(), id);
    return view(get.get(id));
  }

  // X proof via the public oEmbed endpoint (no API key): the tweet must be by the claimed handle and contain CA + code.
  async function verifyX(id, tweetUrl) {
    const c = get.get(id);
    if (!c) throw new Error("claim not found");
    if (c.status === "contested") throw new Error("this claim is under review; a reviewer decides it");
    if (c.status !== "signed") throw new Error("sign the claim first");
    if (!c.x_handle) throw new Error("no X handle on this claim");
    const m = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/.exec(tweetUrl || "");
    if (!m) throw new Error("give a link like https://x.com/handle/status/123…");
    const r = await fetchImpl(`https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(`https://twitter.com/${m[1]}/status/${m[2]}`)}`,
      { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`X did not return the post (HTTP ${r.status}); is it public?`);
    const j = await r.json();
    const author = normHandle((j.author_url || "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, ""));
    const html = String(j.html || "").toLowerCase();
    if (author !== c.x_handle) throw new Error(`post is by @${author}, not @${c.x_handle}`);
    if (!html.includes(c.token)) throw new Error("post does not contain the contract address");
    if (!html.includes(c.code.toLowerCase())) throw new Error(`post does not contain the code ${c.code}`);
    db.prepare("UPDATE claims SET x_ok = 1, x_url = ?, updated = ? WHERE id = ?").run(tweetUrl, now(), id);
    return promote(id);
  }

  // Website proof: https://<site>/.well-known/pinnedca.json → { "chainId": 4663, "tokens": ["0x…"] }
  async function verifyWebsite(id) {
    const c = get.get(id);
    if (!c) throw new Error("claim not found");
    if (c.status === "contested") throw new Error("this claim is under review; a reviewer decides it");
    if (c.status !== "signed") throw new Error("sign the claim first");
    if (!c.website) throw new Error("no website on this claim");
    const j = await dnsSafe(`https://${c.website}/.well-known/pinnedca.json`);
    const list = (Array.isArray(j?.tokens) ? j.tokens : []).map((x) => String(typeof x === "string" ? x : x?.address || "").toLowerCase());
    if (Number(j?.chainId) !== CHAIN_ID || !list.includes(c.token)) throw new Error("pinnedca.json does not list this contract for chainId 4663");
    db.prepare("UPDATE claims SET web_ok = 1, updated = ? WHERE id = ?").run(now(), id);
    return promote(id);
  }

  function promote(id) {
    const c = get.get(id);
    if (!(c.x_ok || c.web_ok) || c.status !== "signed") return view(c);
    const t = tokenRow.get(c.token);
    const holders = db.prepare("SELECT * FROM official WHERE skel = ?").all(t.skel);
    if (holders.some((o) => o.tier === 0)) {
      setStatus.run("rejected", "this ticker belongs to an issuer-registered asset", now(), id);
      return view(get.get(id));
    }
    if (holders.length) {
      if (c.status === "contested") return view(c);
      setStatus.run("contested", `another contract is already official for this ticker (${holders[0].address}); a reviewer will decide`, now(), id);
      log.run(now(), "contest", c.token, t.symbol, `claim ${id} vs ${holders[0].address}`);
      return view(get.get(id));
    }
    // a rival proven claim already waiting on this ticker: both go to review
    const rival = db.prepare(`SELECT c.* FROM claims c JOIN tokens t ON t.address = c.token WHERE c.status = 'pending' AND t.skel = ? AND c.id <> ?`).get(t.skel, id);
    if (rival) {
      if (c.status === "contested") return view(c);
      tx(db, () => {
        setStatus.run("contested", `another contract (${rival.token}) is waiting to become official for this ticker; a reviewer will decide`, now(), id);
        setStatus.run("contested", `disputed by a second proven claim (${c.token}); a reviewer will decide`, now(), rival.id);
        log.run(now(), "contest", c.token, t.symbol, `claim ${id} vs pending ${rival.token}`);
      });
      return view(get.get(id));
    }
    if (pendingMs <= 0) return activate(id);
    tx(db, () => {
      db.prepare("UPDATE claims SET status = 'pending', effective = ?, updated = ? WHERE id = ?").run(now() + pendingMs, now(), id);
      log.run(now(), "pending", c.token, t.symbol, `proven by ${c.role} signature + ${proofs(c)}; official after a public waiting period unless disputed`);
    });
    return view(get.get(id));
  }

  const proofs = (c) => [c.x_ok && `X post by @${c.x_handle}`, c.web_ok && c.website].filter(Boolean).join(" + ");

  function activate(id) {
    const c = get.get(id);
    const t = tokenRow.get(c.token);
    tx(db, () => {
      const holder = db.prepare("SELECT address, tier FROM official WHERE skel = ?").get(t.skel);
      if (holder) {
        setStatus.run(holder.tier === 0 ? "rejected" : "contested", holder.tier === 0 ? "this ticker became an issuer-registered asset during the waiting period"
          : `another contract became official for this ticker during the waiting period (${holder.address}); a reviewer will decide`, now(), id);
        return;
      }
      db.prepare(`INSERT INTO official (address, skel, key, tier, source, x_handle, website, since) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(c.token, t.skel, t.key, `claim:${id}`, c.x_ok ? c.x_handle : null, c.web_ok ? c.website : null, now());
      setStatus.run("official", null, now(), id);
      log.run(now(), "add", c.token, t.symbol, `tier 1 · ${c.role} signature + ${proofs(c)}`);
    });
    return view(get.get(id));
  }

  // Re-check a claim's public proof. Returns true if at least one proof still holds.
  async function proofHolds(c) {
    let unreachable = false;
    if (c.x_ok && c.x_url) {
      const m = /\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/.exec(c.x_url);
      const r = m && await fetchImpl(`https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(`https://twitter.com/${m[1]}/status/${m[2]}`)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (!r || r.status === 429 || r.status >= 500) unreachable = true;
      if (r?.ok) {
        const j = await r.json().catch(() => ({}));
        const html = String(j.html || "").toLowerCase();
        if (html.includes(c.token) && normHandle((j.author_url || "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "")) === c.x_handle) return true;
      }
    }
    if (c.web_ok && c.website) {
      const j = await dnsSafe(`https://${c.website}/.well-known/pinnedca.json`).catch((e) => {
        if (e?.unreachable || e?.name === "TimeoutError" || /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN/i.test(String(e?.message) + String(e?.cause?.code))) unreachable = true;
        return null;
      });
      const list = (Array.isArray(j?.tokens) ? j.tokens : []).map((x) => String(typeof x === "string" ? x : x?.address || "").toLowerCase());
      if (Number(j?.chainId) === CHAIN_ID && list.includes(c.token)) return true;
    }
    return unreachable ? null : false;
  }

  // Run periodically: pending claims whose window passed become official (if their proof still holds);
  // official claims whose proof disappeared twice in a row are revoked.
  const olderSame = db.prepare("SELECT COUNT(*) n FROM tokens INDEXED BY tokens_skel WHERE skel = ? AND block < ? AND +meta = 1");
  async function settle() {
    for (const c of db.prepare("SELECT * FROM claims WHERE status = 'pending' AND effective <= ?").all(now())) {
      try {
      const ok = await proofHolds(c);
      if (ok === null) { say(`claim ${c.id}: proof unreachable, will retry`); continue; }
      const t = tokenRow.get(c.token);
      const older = t?.block ? olderSame.get(t.skel, t.block).n : 0;
      if (ok && older > 0) {
        // the first claimer is not necessarily the real project: a copy launched later can claim first
        setStatus.run("contested", `${older} older contract${older > 1 ? "s" : ""} already used this ticker; a reviewer checks which one the project launched`, now(), c.id);
        log.run(now(), "contest", c.token, t.symbol, `claim ${c.id} held for review: ${older} older contracts with this ticker`);
        say(`claim ${c.id}: held for review`);
        continue;
      }
      if (ok) { activate(c.id); say(`claim ${c.id}: official`); }
      else { setStatus.run("rejected", "the public proof was removed during the waiting period", now(), c.id); log.run(now(), "reject", c.token, tokenRow.get(c.token)?.symbol, "proof removed during waiting period"); }
      } catch (e) { say(`claim ${c.id}: settle failed: ${e.message}`); }
    }
  }
  async function recheck() {
    for (const c of db.prepare("SELECT * FROM claims WHERE status = 'official'").all()) {
      try {
      const ok = await proofHolds(c);
      if (ok === null) continue;
      if (ok) { if (c.fails) db.prepare("UPDATE claims SET fails = 0 WHERE id = ?").run(c.id); continue; }
      const fails = (c.fails || 0) + 1;
      db.prepare("UPDATE claims SET fails = ?, updated = ? WHERE id = ?").run(fails, now(), c.id);
      if (fails >= 2 && db.prepare("SELECT 1 FROM official WHERE address = ? AND tier = 1").get(c.token)) revoke(c.token, "the public proof (X post or website file) is no longer available");
      } catch (e) { say(`claim ${c.id}: recheck failed: ${e.message}`); }
    }
  }

  // anyone can flag a claim during its waiting period: it then waits for a reviewer instead of going live
  function dispute(id, reason) {
    const c = get.get(id);
    if (!c || c.status !== "pending") throw new Error("only a claim in its waiting period can be disputed");
    const why = String(reason || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300);
    if (why.length < 10) throw new Error("say in a sentence why this claim is wrong (10+ characters)");
    tx(db, () => {
      setStatus.run("contested", `disputed by the public: ${why}`, now(), id);
      log.run(now(), "contest", c.token, tokenRow.get(c.token)?.symbol, `public dispute: ${why}`);
    });
    return view(get.get(id));
  }

  // reviewer actions (admin token)
  function decide(id, accept, reason = "") {
    const c = get.get(id);
    if (!c || !["contested", "pending"].includes(c.status)) throw new Error("only contested or pending claims can be decided");
    const t = tokenRow.get(c.token);
    tx(db, () => {
      if (accept) {
        for (const o of db.prepare("SELECT * FROM official WHERE skel = ? AND tier = 1").all(t.skel)) {
          db.prepare("DELETE FROM official WHERE address = ?").run(o.address);
          log.run(now(), "remove", o.address, null, `replaced by ${c.token} after review: ${reason}`);
        }
        db.prepare(`INSERT INTO official (address, skel, key, tier, source, x_handle, website, since) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`)
          .run(c.token, t.skel, t.key, `claim:${id}`, c.x_ok ? c.x_handle : null, c.web_ok ? c.website : null, now());
        setStatus.run("official", reason || null, now(), id);
        log.run(now(), "add", c.token, t.symbol, `tier 1 after review: ${reason}`);
      } else setStatus.run("rejected", reason || "rejected after review", now(), id);
    });
    return view(get.get(id));
  }

  function revoke(address, reason) {
    const a = String(address).toLowerCase();
    const o = db.prepare("SELECT * FROM official WHERE address = ? AND tier = 1").get(a);
    if (!o) throw new Error("not a tier-1 official contract");
    tx(db, () => {
      db.prepare("DELETE FROM official WHERE address = ?").run(a);
      db.prepare("UPDATE claims SET status = 'revoked', reason = ?, updated = ? WHERE token = ? AND status = 'official'").run(reason, now(), a);
      log.run(now(), "remove", a, tokenRow.get(a)?.symbol, `revoked: ${reason}`);
    });
    return { ok: true };
  }

  const pendingFor = db.prepare("SELECT id, token, status, effective, x_handle, website FROM claims WHERE token = ? AND status IN ('pending', 'contested') ORDER BY updated DESC LIMIT 1");
  return { start, sign, verifyX, verifyWebsite, decide, revoke, settle, recheck, dispute, get: (id) => view(get.get(id)), openFor: (a) => pendingFor.get(String(a).toLowerCase()) || null };
}
