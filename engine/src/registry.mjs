// Tier 0: contracts whose issuer publishes them. Robinhood's stock-token registry (public, no key)
// plus the chain's base assets. Anything not in the issuer registry is never shown as an official stock token.
import { config, CHAIN_ID, BASE_TOKENS } from "./config.mjs";
import { tickerKey, skeleton, mixedScript } from "./normalize.mjs";
import { tx } from "./db.mjs";

export function parseAssets(json) {
  const out = [];
  for (const a of json?.assets || []) {
    const dep = (a.deployments || []).find((d) => Number(d.chainId) === CHAIN_ID);
    if (!dep?.contractAddress || !a.tokenSymbol || !/^0x[0-9a-fA-F]{40}$/.test(dep.contractAddress)) continue;
    out.push({
      address: dep.contractAddress.toLowerCase(), symbol: a.tokenSymbol,
      name: (a.tokenName || a.tokenSymbol).replace(/\s*•\s*Robinhood Token$/i, ""),
      decimals: Number(a.tokenDecimals ?? 18), logo: a.logoUrl || null, status: a.status || "",
      source: "robinhood-registry",
    });
  }
  return out;
}

export function applyTier0(db, list, now = Date.now()) {
  const upTok = db.prepare(`INSERT INTO tokens (address, symbol, name, decimals, key, skel, mixed, launchpad, meta)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'registry', 1)
    ON CONFLICT(address) DO UPDATE SET symbol = excluded.symbol, name = excluded.name, decimals = excluded.decimals,
      key = excluded.key, skel = excluded.skel, mixed = excluded.mixed, meta = 1`);
  const upOff = db.prepare(`INSERT INTO official (address, skel, key, tier, source, logo, since) VALUES (?, ?, ?, 0, ?, ?, ?)
    ON CONFLICT(address) DO UPDATE SET skel = excluded.skel, key = excluded.key, source = excluded.source, logo = excluded.logo`);
  const log = db.prepare("INSERT INTO changelog (ts, action, address, symbol, detail) VALUES (?, ?, ?, ?, ?)");
  const existing = new Set(db.prepare("SELECT address FROM official WHERE tier = 0").all().map((r) => r.address));
  const incoming = new Set(list.map((t) => t.address));
  let added = 0, removed = 0;
  tx(db, () => {
    for (const t of list) {
      upTok.run(t.address, t.symbol, t.name, t.decimals, tickerKey(t.symbol), skeleton(t.symbol), mixedScript(t.symbol) ? 1 : 0);
      upOff.run(t.address, skeleton(t.symbol), tickerKey(t.symbol), t.source, t.logo || null, now);
      if (!existing.has(t.address)) { log.run(now, "add", t.address, t.symbol, `tier 0 · ${t.source}`); added++; }
    }
    for (const a of existing) {
      if (incoming.has(a)) continue;
      const sym = db.prepare("SELECT symbol FROM tokens WHERE address = ?").get(a)?.symbol;
      db.prepare("DELETE FROM official WHERE address = ?").run(a);
      log.run(now, "remove", a, sym, "no longer in the issuer registry");
      removed++;
    }
  });
  return { added, removed, total: list.length };
}

export async function syncTier0(ctx) {
  const r = await (ctx.fetch || fetch)(`${config.rhApi}/assets`, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`registry HTTP ${r.status}`);
  const stocks = parseAssets(await r.json());
  if (stocks.length < 50) throw new Error(`registry returned only ${stocks.length} tokens; keeping the current list`);
  return applyTier0(ctx.db, [...BASE_TOKENS, ...stocks]);
}
