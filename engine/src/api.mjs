import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { config, factories } from "./config.mjs";
import { getMeta, setMeta } from "./db.mjs";
import { Worker } from "node:worker_threads";
import { buildTokenList, badgeSvg } from "./publish.mjs";
import { tickerKey } from "./normalize.mjs";
import { launchpadName } from "./labels.mjs";
import { readFileSync } from "node:fs";

// the same ticker normaliser the engine uses, served to the browser for the live lookalike tester
const normalizeSrc = readFileSync(new URL("./normalize.mjs", import.meta.url), "utf8");
const confusablesSrc = readFileSync(new URL("./confusables.mjs", import.meta.url), "utf8");

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8" };
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function send(res, status, body, headers = {}) {
  const isStr = typeof body === "string" || Buffer.isBuffer(body);
  res.writeHead(status, {
    "content-type": isStr ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin", ...headers,
  });
  res.end(isStr ? body : JSON.stringify(body));
}

function limiter(perMin) {
  const hits = new Map();
  return (ip) => {
    const now = Date.now(), w = hits.get(ip) || { n: 0, t: now };
    if (now - w.t > 60_000) { w.n = 0; w.t = now; }
    w.n++; hits.set(ip, w);
    if (hits.size > 50_000) hits.clear();
    return w.n <= perMin;
  };
}

async function body(req, max = 16_384) {
  let s = "";
  for await (const c of req) { s += c; if (s.length > max) throw Object.assign(new Error("body too large"), { status: 413 }); }
  try { return s ? JSON.parse(s) : {}; } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}

// Expensive aggregate reads are cached: the database is shared with the indexer and node:sqlite is synchronous.
function cached(ms, fn) {
  const memo = new Map();
  return (...a) => {
    const k = JSON.stringify(a), hit = memo.get(k);
    if (hit && Date.now() - hit.at < ms) return hit.v;
    const v = fn(...a);
    if (memo.size >= 64) memo.delete(memo.keys().next().value);
    memo.set(k, { at: Date.now(), v });
    return v;
  };
}

const int = (v, dflt, min, max) => { const n = Number(v); return Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : dflt; };
const HOURS = new Set([1, 6, 24, 168, 720]);
// the client address, behind a proxy that appends the real peer to X-Forwarded-For (nginx, Caddy, Cloudflare)
function clientIp(req) {
  if (!config.trustProxy) return req.socket.remoteAddress || "?";
  // CF-Connecting-IP is only trusted when the site really sits behind Cloudflare (anyone can send the header)
  const cf = config.trustCloudflare && req.headers["cf-connecting-ip"]; if (cf) return String(cf);
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
  return xff[xff.length - 1] || req.socket.remoteAddress || "?";
}

const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function embedHtml(l) {
  const ok = l.label === "official", bad = l.label === "same_ticker" || l.label === "lookalike";
  const tone = ok ? "#4ade80" : bad ? "#e879f9" : "#d4d4d8";
  const status = ok ? "✓ OFFICIAL CONTRACT" : bad ? `✕ NOT OFFICIAL · this contract is a copy of $${h(l.official?.symbol)}` : l.label === "unknown" ? "NOT INDEXED" : "UNVERIFIED · no official yet";
  // on a copy, the address shown (and copied) is the official one, labelled as such
  const shown = bad && l.official?.address ? l.official.address : l.address;
  const site = config.siteUrl;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
  body{margin:0;font:13px/1.4 ui-monospace,Menlo,Consolas,monospace;background:#0a0a0a;color:#e5e7eb}
  .c{border:1px solid ${tone};padding:12px 14px;display:grid;grid-template-columns:44px 1fr;gap:4px 12px;align-items:center;height:104px;box-sizing:border-box}
  img{width:44px;height:44px;grid-row:span 2;background:#111;object-fit:cover}.t{font-weight:700;font-size:15px}.s{color:${tone};font-size:11px;letter-spacing:.06em}
  .a{grid-column:1/3;display:flex;gap:8px;align-items:center}code{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#d4d4d8}
  button{background:${tone};color:#000;border:0;padding:5px 9px;font:700 11px ui-monospace,monospace;cursor:pointer}a{color:#9ca3af;font-size:10px;text-decoration:none}
  </style></head><body><div class="c"><img src="/api/logo/${h(l.address)}?v=3" alt="" onerror="this.style.visibility='hidden'">
  <div class="t">$${h(l.symbol || "?")} <span style="font-weight:400;color:#9ca3af">${h(l.name || "")}</span></div><div class="s">${status}</div>
  <div class="a">${bad ? '<span style="color:#4ade80;font-size:10px">REAL CA</span>' : ""}<code id="ca">${h(shown)}</code><button onclick="var b=this,t=document.getElementById('ca').textContent;(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){b.textContent='COPIED'},function(){var r=document.createRange();r.selectNodeContents(document.getElementById('ca'));getSelection().removeAllRanges();getSelection().addRange(r);b.textContent='PRESS CTRL+C'})">${bad ? "COPY REAL" : "COPY"}</button>
  <a href="${h(site)}/?q=${h(l.address)}" target="_blank" rel="noopener">${ok ? "verified" : "not verified"} · ${h(config.productName)} ↗</a></div></div></body></html>`;
}

export function makeApi(ctx) {
  const { db, labels, claims, market } = ctx;
  const general = limiter(240), writes = limiter(20), marketHits = limiter(40), logoHits = limiter(900), walletHits = limiter(6);

  // Whole-table counts walk ~2M index entries: tens of seconds to minutes on a busy shared disk, and node:sqlite
  // blocks the thread that runs them. A worker thread recounts every 10 minutes; requests use the last result
  // (kept in meta, so a restart has numbers at once) plus the launches indexed since, read by rowid.
  const countOf = (sql, ...a) => db.prepare(sql).get(...a).n;
  let counts = (() => { try { return JSON.parse(getMeta(db, "counts", "null")); } catch { return null; } })();
  let counting = false;
  const recount = () => {
    if (counting || ctx.noCountWorker || config.dbPath === ":memory:") return;
    counting = true;
    const w = new Worker(new URL("./counts-worker.mjs", import.meta.url), { workerData: { dbPath: config.dbPath } });
    w.once("message", (m) => { counts = m; try { setMeta(db, "counts", JSON.stringify(m)); } catch { /* the next recount retries */ } });
    w.once("error", () => {}); w.once("exit", () => { counting = false; });
  };
  recount(); setInterval(recount, 10 * 60_000).unref();
  const heavy = () => counts || {
    // no count yet (first start): a cheap estimate from the newest rowid until the worker answers
    rowid: Number(db.prepare("SELECT MAX(rowid) r FROM tokens").get().r || 0), tokens: 0, labelled: 0, metadataPending: 0, perPad: {}, estimate: true,
  };
  const stats = cached(15_000, () => {
    const c = countOf;
    const target = Number(getMeta(db, "backfill:target", 0));
    const hv = heavy();
    // launches since the last full count: rowids only grow, so this reads a handful of rows
    const fresh = hv.estimate ? { n: 0, m: 0 } : db.prepare("SELECT COUNT(*) n, SUM(meta = 1) m FROM tokens WHERE rowid > ? AND launchpad <> 'registry'").get(hv.rowid);
    return {
      tokens: hv.estimate ? hv.rowid : hv.tokens + (fresh.n || 0),
      labelled: hv.labelled + (fresh.m || 0),
      metadataPending: hv.metadataPending,
      scope: { copies: hv.copies ?? null, launches7d: hv.launches7d ?? null, at: hv.at ?? null },
      official: { issuer: c("SELECT COUNT(*) n FROM official WHERE tier = 0"), creatorVerified: c("SELECT COUNT(*) n FROM official WHERE tier = 1") },
      claimsOpen: c("SELECT COUNT(*) n FROM claims WHERE status IN ('signed','contested')"),
      backfill: {
        target, done: Number(getMeta(db, "backfill:done", 0)) >= target && target > 0,
        launchpads: factories.map((f) => {
          const cur = Number(getMeta(db, `cursor:${f.id}`, f.fromBlock));
          const pct = target > f.fromBlock ? Math.min(100, Math.round(((cur - f.fromBlock) / (target - f.fromBlock)) * 1000) / 10) : 100;
          return { id: f.id, name: f.name, progress: pct, tokens: hv.perPad[f.id] || 0 };
        }),
      },
      live: { head: Number(getMeta(db, "tail:head", 0)), cursor: Number(getMeta(db, "tail:cursor", 0)), at: Number(getMeta(db, "tail:at", 0)) },
    };
  });

  const recent = cached(3_000, (limit, after = 0) => db.prepare(`SELECT address FROM tokens INDEXED BY tokens_block WHERE meta = 1 AND launchpad <> 'registry' AND block > ? ORDER BY block DESC LIMIT ?`)
    .all(after, limit).map((r) => labels.forToken(r.address)));

  const collisions = cached(60_000, (hours, limit) => {
    const since = Math.floor(Date.now() / 1000) - hours * 3600;
    const top = db.prepare(`SELECT key, COUNT(*) n, MAX(block) last FROM tokens INDEXED BY tokens_ts_key WHERE ts >= ? AND meta = 1 AND key <> '' GROUP BY key HAVING n > 1 ORDER BY n DESC LIMIT ?`)
      .all(since, limit);
    // launchpads per ticker from the window's own rows (one range read), not from each ticker's whole history
    const byKey = new Map();
    for (const x of db.prepare("SELECT key, launchpad, COUNT(*) n FROM tokens INDEXED BY tokens_ts WHERE ts >= ? AND meta = 1 AND key <> '' GROUP BY key, launchpad").all(since)) {
      if (!byKey.has(x.key)) byKey.set(x.key, []);
      byKey.get(x.key).push(x);
    }
    const off = db.prepare("SELECT address FROM official WHERE key = ?");
    return top.map((r) => {
        const o = off.get(r.key);
        const pads = (byKey.get(r.key) || []).sort((a, b) => b.n - a.n);
        return { ticker: r.key, contracts: r.n, official: o?.address || null, last: r.last,
          launchpads: pads.map((x) => ({ id: x.launchpad, name: launchpadName(x.launchpad), n: x.n })) };
      });
  });

  // typeahead: tickers starting with what was typed, most-launched first, with the official contract if any
  const suggest = cached(30_000, (prefix) => {
    const hi = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
    const keys = db.prepare(`SELECT key, COUNT(*) n, MAX(block) last FROM tokens INDEXED BY tokens_key WHERE key >= ? AND key < ? AND meta = 1 GROUP BY key ORDER BY (key = ?) DESC, n DESC LIMIT 8`).all(prefix, hi, prefix);
    const off = db.prepare("SELECT o.address, t.symbol, t.name FROM official o JOIN tokens t ON t.address = o.address WHERE o.key = ?");
    const newest = db.prepare("SELECT address, symbol, name FROM tokens INDEXED BY tokens_key WHERE key = ? AND meta = 1 ORDER BY block DESC LIMIT 1");
    return keys.map((k) => {
      const o = off.get(k.key), top = o || newest.get(k.key);
      return { ticker: k.key, contracts: k.n, official: !!o, address: top?.address || null, symbol: top?.symbol || k.key, name: top?.name || "" };
    });
  });

  // live push: new launches as Server-Sent Events, read once per tick for everyone
  const streams = new Set(); const perIp = new Map();
  let streamBlock = Number(db.prepare("SELECT MAX(block) b FROM tokens WHERE launchpad <> 'registry'").get().b || 0);
  setInterval(() => {
    if (!streams.size) return;
    const rows = db.prepare(`SELECT address, block FROM tokens INDEXED BY tokens_block WHERE block > ? AND meta = 1 AND launchpad <> 'registry' ORDER BY block ASC LIMIT 50`).all(streamBlock);
    const msg = rows.length ? `event: launches\ndata: ${JSON.stringify(rows.map((r) => labels.forToken(r.address)))}\n\n` : ": ping\n\n";
    if (rows.length) streamBlock = rows[rows.length - 1].block;
    for (const r of streams) { try { r.write(msg); } catch { /* closed */ } }
  }, 2000).unref();

  // launches per minute over the last hour, and how many of them reuse a ticker another contract already has
  const activity = cached(20_000, () => {
    const now = Math.floor(Date.now() / 1000), since = now - 3600, since24 = now - 86400;
    const rows = db.prepare("SELECT key, ts, block FROM tokens INDEXED BY tokens_ts_key WHERE ts >= ? AND meta = 1 AND launchpad <> 'registry'").all(since24);
    const firstBlock = db.prepare("SELECT MIN(block) b FROM tokens INDEXED BY tokens_key_block WHERE key = ?");
    const memo = new Map();
    const reused = (r) => { if (!r.key) return false; if (!memo.has(r.key)) memo.set(r.key, firstBlock.get(r.key).b); return r.block > memo.get(r.key); };
    const minutes = Array.from({ length: 60 }, () => ({ launches: 0, copies: 0 }));
    let launches24 = 0, copies24 = 0;
    for (const r of rows) {
      launches24++;
      const c = reused(r);
      if (c) copies24++;
      if (r.ts >= since) { const i = Math.min(59, Math.floor((r.ts - since) / 60)); minutes[i].launches++; if (c) minutes[i].copies++; }
    }
    return { now, minutes, launches24h: launches24, copies24h: copies24, launches1h: minutes.reduce((a, m) => a + m.launches, 0), copies1h: minutes.reduce((a, m) => a + m.copies, 0) };
  });

  const isAdmin = (req) => {
    const t = String(req.headers["x-admin-token"] || "");
    if (!config.adminToken || t.length !== config.adminToken.length) return false;
    return timingSafeEqual(Buffer.from(t), Buffer.from(config.adminToken));
  };

  async function staticFile(res, path) {
    const ALIAS = { "/": "index.html", "/about": "method.html", "/method": "method.html", "/methodology": "method.html" };
    const rel = ALIAS[path] || decodeURIComponent(path).replace(/^\/+/, "");
    if (/^brand\/.*\.html$/i.test(rel)) return send(res, 404, "not found");
    const full = normalize(join(config.webDir, rel));
    if (!full.startsWith(normalize(config.webDir))) return send(res, 403, "forbidden");
    try {
      const data = await readFile(full);
      send(res, 200, data, { "content-type": TYPES[extname(full)] || "application/octet-stream", "cache-control": extname(full) === ".html" ? "no-store" : "public, max-age=300" });
    } catch { send(res, 404, "not found"); }
  }

  async function handle(req, res) {
    const ip = clientIp(req);
    const url = new URL(req.url, "http://x");
    // logos have their own, looser budget: one page shows dozens of them
    const lm = req.method === "GET" && /^\/api\/logo\/(0x[0-9a-fA-F]{40})$/.exec(url.pathname);
    if (lm) {
      if (!ctx.logos || !logoHits(ip)) return send(res, 404, "no logo", { "cache-control": "public, max-age=60" });
      try {
        const l = await ctx.logos.logo(lm[1]);
        if (l?.remote) { res.writeHead(302, { location: l.remote, "cache-control": "public, max-age=86400", "referrer-policy": "no-referrer" }); return res.end(); }
        if (l) return send(res, 200, l.data, { "content-type": l.type, "cache-control": "public, max-age=86400", "content-security-policy": "default-src 'none'", "access-control-allow-origin": "*" });
      } catch { /* fall through */ }
      return send(res, 404, "no logo", { "cache-control": "public, max-age=60" });
    }
    if (!general(ip)) return send(res, 429, { error: "too many requests" });
    const p = url.pathname, q = url.searchParams;
    const cors = { "access-control-allow-origin": "*" };
    if (req.method === "OPTIONS") return send(res, 204, "", { ...cors, "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST" });

    if (req.method === "GET" || req.method === "HEAD") {
      if (p === "/api/health") return send(res, 200, { ok: true, liveAt: Number(getMeta(db, "tail:at", 0)) }, cors);
      if (p === "/api/stats") return send(res, 200, stats(), cors);
      if (p === "/tokenlist.json") return send(res, 200, buildTokenList(db), { ...cors, "cache-control": "public, max-age=60" });
      let m;
      if ((m = /^\/api\/check\/(0x[0-9a-fA-F]{40})$/.exec(p))) return send(res, 200, { ...(await labels.forAddress(m[1])), claim: claims.openFor(m[1]) }, cors);
      if (p === "/api/resolve") {
        const r = labels.forSymbol((q.get("symbol") || "").slice(0, 64), { limit: int(q.get("limit"), 25, 1, 100) });
        return r ? send(res, 200, r, cors) : send(res, 400, { error: "symbol required" }, cors);
      }
      if (p === "/api/search") {
        const raw = (q.get("q") || "").trim().slice(0, 400);
        // a bare 40-hex address (copied without 0x) is an address, not a ticker
        const full = /^[0-9a-fA-F]{40}$/.test(raw) ? ["0x" + raw] : raw.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
        if (full) return send(res, 200, { type: "address", result: { ...(await labels.forAddress(full[0])), claim: claims.openFor(full[0]) } }, cors);
        const part = /^0x([0-9a-fA-F]{2,39})\s*(?:…|\.{2,}|\s)?\s*([0-9a-fA-F]{0,12})$/.exec(raw.replace(/\s+/g, " "));
        if (part && (/…|\.\./.test(raw) || /^0x[0-9a-fA-F]+$/.test(raw))) {
          const pre = ("0x" + part[1]).toLowerCase(), suf = (part[2] || "").toLowerCase();
          const rows = pre.length >= 6 ? db.prepare("SELECT address FROM tokens WHERE address >= ? AND address < ? AND address LIKE ? LIMIT 12")
            .all(pre, pre.slice(0, -1) + String.fromCharCode(pre.charCodeAt(pre.length - 1) + 1), `%${suf}`) : [];
          return send(res, 200, { type: "partial", prefix: pre, suffix: suf, result: rows.map((r) => labels.forToken(r.address)) }, cors);
        }
        const s = raw.slice(0, 64);
        if (!tickerKey(s)) return send(res, 400, { error: "type a ticker or a 0x address" }, cors);
        return send(res, 200, { type: "symbol", result: labels.forSymbol(s) }, cors);
      }
      if ((m = /^\/api\/market\/(0x[0-9a-fA-F]{40})$/.exec(p))) {
        if (!market) return send(res, 404, { error: "not found" });
        if (!marketHits(ip)) return send(res, 429, { error: "too many requests" }, cors);
        const r = await market.get(m[1], { lite: q.get("lite") === "1" });
        return r ? send(res, 200, r, { ...cors, "cache-control": "public, max-age=60" }) : send(res, 404, { error: "contract not indexed" }, cors);
      }
      if (p === "/api/activity") return send(res, 200, activity(), cors);
      if ((m = /^\/api\/deployer\/(0x[0-9a-fA-F]{40})$/.exec(p)) && ctx.deployers) {
        if (!marketHits(ip)) return send(res, 429, { error: "too many requests" }, cors);
        const r = q.get("by") === "token" ? await ctx.deployers.forToken(m[1]) : await ctx.deployers.profile(m[1]);
        return r ? send(res, 200, r, { ...cors, "cache-control": "public, max-age=60" }) : send(res, 404, { error: "launcher unknown" }, cors);
      }
      if ((m = /^\/api\/wallet\/(0x[0-9a-fA-F]{40})$/.exec(p)) && ctx.wallet) {
        if (!walletHits(ip)) return send(res, 429, { error: "wallet checks are limited to 6 a minute" }, cors);
        return send(res, 200, await ctx.wallet.check(m[1]), { ...cors, "cache-control": "private, max-age=60" });
      }
      if ((m = /^\/api\/larp\/(0x[0-9a-fA-F]{40})$/.exec(p)) && ctx.larp) {
        if (!marketHits(ip)) return send(res, 429, { error: "too many requests" }, cors);
        const r = await ctx.larp.check(m[1]);
        return r ? send(res, 200, r, { ...cors, "cache-control": "public, max-age=300" }) : send(res, 404, { error: "not an indexed token" }, cors);
      }
      if ((m = /^\/api\/contract\/(0x[0-9a-fA-F]{40})$/.exec(p)) && ctx.contracts) {
        if (!marketHits(ip)) return send(res, 429, { error: "too many requests" }, cors);
        const r = await ctx.contracts.check(m[1]);
        return r ? send(res, 200, r, { ...cors, "cache-control": r.partial ? "no-store" : "public, max-age=120" }) : send(res, 404, { error: "not an indexed token" }, cors);
      }
      if ((m = /^\/embed\/(0x[0-9a-fA-F]{40})$/.exec(p))) {
        // the only page meant to be framed by other sites: a small live card for a project's own website
        const l = labels.forToken(m[1]);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=120",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; script-src 'unsafe-inline'; frame-ancestors *" });
        return res.end(embedHtml(l));
      }
      if (p === "/api/leaderboard" && ctx.leaderboard) return send(res, 200, ctx.leaderboard.board(HOURS.has(Number(q.get("hours"))) && Number(q.get("hours")) <= 168 ? Number(q.get("hours")) : 24), cors);
      if ((m = /^\/feed\/\$?([^/]{1,32})\.rss$/.exec(p)) && ctx.alerts) {
        const x = ctx.alerts.rss(decodeURIComponent(m[1]));
        return x ? send(res, 200, x, { ...cors, "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=120" }) : send(res, 400, "unknown ticker");
      }
      if (p === "/api/suggest") {
        const k = tickerKey((q.get("q") || "").slice(0, 32)) || (q.get("q") || "").trim().toUpperCase().replace(/^\$/, "").slice(0, 32);
        return send(res, 200, k.length >= 2 ? suggest(k) : [], { ...cors, "cache-control": "public, max-age=30" });
      }
      if (p === "/api/stream") {
        if (streams.size >= 500 || (perIp.get(ip) || 0) >= 4) return send(res, 429, { error: "too many live connections" }, cors);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no", ...cors });
        res.write("retry: 5000\n\n");
        streams.add(res); perIp.set(ip, (perIp.get(ip) || 0) + 1);
        req.on("close", () => { streams.delete(res); const n = (perIp.get(ip) || 1) - 1; if (n) perIp.set(ip, n); else perIp.delete(ip); });
        return;
      }
      if (p === "/api/recent") return send(res, 200, recent(int(q.get("limit"), 50, 1, 200), int(q.get("after"), 0, 0, 1e12)), cors);
      if (p === "/lib/confusables.mjs") return send(res, 200, confusablesSrc, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600" });
      if (p === "/lib/normalize.mjs") return send(res, 200, normalizeSrc, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" });
      if (p === "/api/collisions") return send(res, 200, collisions(HOURS.has(Number(q.get("hours"))) ? Number(q.get("hours")) : 24, int(q.get("limit"), 20, 1, 100)), cors);
      if (p === "/api/changelog") return send(res, 200, db.prepare("SELECT * FROM changelog ORDER BY id DESC LIMIT ?").all(int(q.get("limit"), 100, 1, 500)), cors);
      if ((m = /^\/api\/claims\/([\w-]{8,20})$/.exec(p))) { const c = claims.get(m[1]); return c ? send(res, 200, c) : send(res, 404, { error: "not found" }); }
      if ((m = /^\/badge\/(0x[0-9a-fA-F]{40})\.svg$/.exec(p))) {
        const l = labels.forToken(m[1]);
        return send(res, 200, badgeSvg(l.label, l.symbol, l.address), { ...cors, "content-type": "image/svg+xml", "cache-control": "public, max-age=300" });
      }
      if (p.startsWith("/api/")) return send(res, 404, { error: "not found" });
      return staticFile(res, p);
    }

    if (req.method === "POST") {
      if (!writes(ip)) return send(res, 429, { error: "too many requests" });
      const b = await body(req);
      if (!b || typeof b !== "object" || Array.isArray(b)) return send(res, 400, { error: "send a JSON object" });
      let m;
      if (p === "/api/claims") return send(res, 201, await claims.start({ token: b.token, claimant: b.claimant, xHandle: b.xHandle, website: b.website }));
      if ((m = /^\/api\/claims\/([\w-]{8,20})\/sign$/.exec(p))) return send(res, 200, await claims.sign(m[1], b.signature));
      if ((m = /^\/api\/claims\/([\w-]{8,20})\/x$/.exec(p))) return send(res, 200, await claims.verifyX(m[1], b.url));
      if ((m = /^\/api\/claims\/([\w-]{8,20})\/website$/.exec(p))) return send(res, 200, await claims.verifyWebsite(m[1]));
      if ((m = /^\/api\/claims\/([\w-]{8,20})\/dispute$/.exec(p))) return send(res, 200, claims.dispute(m[1], b.reason));
      if (p.startsWith("/api/admin/")) {
        if (!isAdmin(req)) return send(res, 403, { error: "forbidden" });
        if ((m = /^\/api\/admin\/claims\/([\w-]{8,20})\/decide$/.exec(p))) return send(res, 200, claims.decide(m[1], !!b.accept, String(b.reason || "")));
        if (p === "/api/admin/revoke") return send(res, 200, claims.revoke(b.address, String(b.reason || "")));
      }
      return send(res, 404, { error: "not found" });
    }
    send(res, 405, { error: "method not allowed" });
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e.status || (/not found/.test(e.message) ? 404 : 400);
      const internal = !e.status && /sqlite|SQLITE|database|ENOENT|EACCES|Cannot read|undefined/.test(e.message);
      if (internal) console.error("api error", req.url, e);
      if (!res.headersSent) send(res, internal ? 500 : status, { error: internal ? "internal error" : e.message });
    });
  });
}
