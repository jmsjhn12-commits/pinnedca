// Deployer profiles: facts about the address that launched a token, read from our own index.
// Facts only (counts, dates, which tickers it reused); never a verdict about the person behind it.
import { launchpadName } from "./labels.mjs";

const ADDR = /^0x[0-9a-f]{40}$/;

import { rpcTurns } from "./rpc.mjs";
export function makeDeployers({ db, rpc, labels }) {
  db.exec(`CREATE TABLE IF NOT EXISTS accounts (
    address TEXT PRIMARY KEY, kind TEXT, nonce INTEGER, at INTEGER NOT NULL
  )`);

  const tok = db.prepare("SELECT address, creator, sender, tx FROM tokens WHERE address = ?");
  const setSender = db.prepare("UPDATE tokens SET sender = ? WHERE address = ?");
  const getAcct = db.prepare("SELECT * FROM accounts WHERE address = ?");
  const putAcct = db.prepare("INSERT OR REPLACE INTO accounts (address, kind, nonce, at) VALUES (?, ?, ?, ?)");
  const byCreator = db.prepare(`SELECT launchpad, COUNT(*) n, MIN(ts) first, MAX(ts) last FROM tokens INDEXED BY tokens_creator WHERE creator = ? GROUP BY launchpad`);
  const bySender = db.prepare(`SELECT launchpad, COUNT(*) n, MIN(ts) first, MAX(ts) last FROM tokens INDEXED BY tokens_sender WHERE sender = ? AND creator IS NULL GROUP BY launchpad`);
  const recentOf = db.prepare(`SELECT address, key, block, ts FROM tokens WHERE (creator = ?1 OR (sender = ?1 AND creator IS NULL)) AND meta = 1 ORDER BY block DESC LIMIT ?2`);
  const earlierSameKey = db.prepare(`SELECT 1 FROM tokens INDEXED BY tokens_key WHERE key = ? AND block < ? AND meta = 1 LIMIT 1`);
  const officialOf = db.prepare(`SELECT COUNT(*) n FROM official o JOIN tokens t ON t.address = o.address WHERE t.creator = ?1 OR (t.sender = ?1 AND t.creator IS NULL)`);
  const last24 = db.prepare(`SELECT COUNT(*) n FROM tokens WHERE (creator = ?1 OR (sender = ?1 AND creator IS NULL)) AND ts >= ?2`);

  // who launched this token: the creator in the launch event, else the launch transaction's sender
  async function launcherOf(address) {
    const t = tok.get(address);
    if (!t) return null;
    if (t.creator) return { address: t.creator, via: "event" };
    if (t.sender) return { address: t.sender, via: "tx" };
    if (!t.tx) return null;
    const txn = await rpc.call("eth_getTransactionByHash", [t.tx]).catch(() => null);
    const from = txn?.from?.toLowerCase();
    if (!from || !ADDR.test(from)) return null;
    setSender.run(from, address);
    return { address: from, via: "tx" };
  }

  // EOA, smart account (EIP-7702 delegated EOA) or contract; refreshed daily
  async function account(address) {
    const hit = getAcct.get(address);
    if (hit && Date.now() - hit.at < 86_400_000) return hit;
    const [code, nonce] = await Promise.all([
      rpc.call("eth_getCode", [address, "latest"]).catch(() => null),
      rpc.call("eth_getTransactionCount", [address, "latest"]).catch(() => null),
    ]);
    if (code == null) return hit || null;
    const kind = code === "0x" ? "wallet" : code.startsWith("0xef0100") ? "delegated-wallet" : "contract";
    const row = { address, kind, nonce: nonce == null ? null : Number(nonce), at: Date.now() };
    putAcct.run(row.address, row.kind, row.nonce, row.at);
    return row;
  }

  const memo = new Map();
  async function profile(address, { recent = 20 } = {}) {
    const a = String(address).toLowerCase();
    if (!ADDR.test(a)) return null;
    const hit = memo.get(a);
    if (hit && Date.now() - hit.at < 60_000) return hit.v;
    const pads = new Map();
    for (const r of [...byCreator.all(a), ...bySender.all(a)]) {
      const p = pads.get(r.launchpad) || { id: r.launchpad, name: launchpadName(r.launchpad), n: 0, first: r.first, last: r.last };
      p.n += r.n; p.first = Math.min(p.first, r.first); p.last = Math.max(p.last, r.last);
      pads.set(r.launchpad, p);
    }
    const launches = [...pads.values()].reduce((s, p) => s + p.n, 0);
    // "reused a ticker": another contract already had that ticker when this one launched (newest 400 measured)
    const sample = recentOf.all(a, 400);
    const reused = sample.filter((r) => r.key && earlierSameKey.get(r.key, r.block)).length;
    const acct = await account(a);
    const v = {
      address: a, account: acct ? { kind: acct.kind, transactions: acct.nonce } : null,
      launches, launches24h: last24.get(a, Math.floor(Date.now() / 1000) - 86400).n,
      first: launches ? Math.min(...[...pads.values()].map((p) => p.first)) : null,
      last: launches ? Math.max(...[...pads.values()].map((p) => p.last)) : null,
      reusedTicker: { measured: sample.length, n: reused, pct: sample.length ? Math.round((reused / sample.length) * 1000) / 10 : null },
      official: officialOf.get(a).n,
      launchpads: [...pads.values()].sort((x, y) => y.n - x.n),
      recent: sample.slice(0, recent).map((r) => labels.forToken(r.address)),
      note: launches > 50 ? "This address launched many tokens. It may be a launchpad's shared launcher or a bot wallet, not one project's wallet." : null,
    };
    if (memo.size > 200) memo.clear();
    memo.set(a, { at: Date.now(), v });
    return v;
  }

  // compact summary for a token page: who launched it and what else they launched
  async function forToken(address) {
    const l = await launcherOf(String(address).toLowerCase());
    if (!l) return null;
    const p = await profile(l.address, { recent: 8 });
    return p && { ...p, via: l.via };
  }

  // background: fill the launch-tx sender for launchpads whose event has no creator, newest first,
  // 100 lookups per JSON-RPC batch request
  const noSender = db.prepare(`SELECT address, tx FROM tokens INDEXED BY tokens_block WHERE creator IS NULL AND sender IS NULL AND tx IS NOT NULL
    AND launchpad <> 'registry' AND block < ? ORDER BY block DESC LIMIT 10`);
  let below = Number.MAX_SAFE_INTEGER;
  async function fillSenders(rpcUrl) {
    const rows = noSender.all(below);
    if (!rows.length) return 0;
    await rpcTurns(rows.length, 4); // each item of a batch counts against the node's limit
    const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(rows.map((r, i) => ({ jsonrpc: "2.0", id: i, method: "eth_getTransactionByHash", params: [r.tx] }))),
      signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw Object.assign(new Error(`rpc batch http ${res.status}`), { status: res.status });
    const out = await res.json();
    if (!Array.isArray(out)) throw new Error("rpc batch: not an array");
    const byId = new Map(out.map((o) => [o.id, o]));
    db.exec("BEGIN");
    try {
      rows.forEach((r, i) => { const from = byId.get(i)?.result?.from?.toLowerCase(); if (from && ADDR.test(from)) setSender.run(from, r.address); });
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    // rows whose tx was not found stay NULL; move the window past them
    below = db.prepare("SELECT block FROM tokens WHERE address = ?").get(rows[rows.length - 1].address).block;
    return rows.length;
  }

  return { profile, forToken, launcherOf, fillSenders };
}
