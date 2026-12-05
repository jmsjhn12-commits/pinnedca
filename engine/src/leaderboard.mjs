// Leaderboards built from our own index: who launches the most contracts, how often launchpads see reused
// tickers, and which official tickers are copied the most. Counts only; no judgement of the people behind addresses.
import { launchpadName } from "./labels.mjs";

export function makeLeaderboard({ db }) {
  const memo = new Map();
  function board(hours) {
    const hit = memo.get(hours);
    if (hit && Date.now() - hit.at < 300_000) return hit.v;
    const since = Math.floor(Date.now() / 1000) - hours * 3600;
    const rows = db.prepare(`SELECT address, key, block, launchpad, COALESCE(creator, sender) who FROM tokens INDEXED BY tokens_ts
      WHERE ts >= ? AND meta = 1 AND launchpad <> 'registry'`).all(since);
    const earlier = db.prepare("SELECT 1 FROM tokens INDEXED BY tokens_key_block WHERE key = ? AND block < ? AND meta = 1 LIMIT 1");
    const official = new Map(db.prepare("SELECT o.key, o.address, t.symbol FROM official o JOIN tokens t ON t.address = o.address").all().map((r) => [r.key, r]));
    const who = new Map(), pads = new Map(), copied = new Map();
    for (const r of rows) {
      const reused = !!(r.key && earlier.get(r.key, r.block));
      if (r.who) { const w = who.get(r.who) || { address: r.who, launches: 0, reused: 0, pads: new Set() }; w.launches++; if (reused) w.reused++; w.pads.add(r.launchpad); who.set(r.who, w); }
      const p = pads.get(r.launchpad) || { id: r.launchpad, name: launchpadName(r.launchpad), launches: 0, reused: 0 }; p.launches++; if (reused) p.reused++; pads.set(r.launchpad, p);
      const o = official.get(r.key);
      if (o && o.address !== r.address) { const c = copied.get(r.key) || { ticker: r.key, official: o.address, symbol: o.symbol, copies: 0 }; c.copies++; copied.set(r.key, c); }
    }
    const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
    const v = {
      hours, launches: rows.length, at: Date.now(),
      launchers: [...who.values()].sort((a, b) => b.launches - a.launches).slice(0, 15)
        .map((w) => ({ address: w.address, launches: w.launches, reused: w.reused, reusedPct: pct(w.reused, w.launches), launchpads: [...w.pads].map(launchpadName) })),
      launchpads: [...pads.values()].filter((p) => p.launches >= 5).map((p) => ({ ...p, reusedPct: pct(p.reused, p.launches) })).sort((a, b) => b.launches - a.launches),
      copiedOfficials: [...copied.values()].sort((a, b) => b.copies - a.copies).slice(0, 15),
    };
    memo.set(hours, { at: Date.now(), v });
    return v;
  }
  return { board };
}
