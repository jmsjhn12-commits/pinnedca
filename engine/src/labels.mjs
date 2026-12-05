// Label engine. Labels describe contracts with facts, never people, and never say "scam":
//   official    - this is the proven contract for its ticker
//   same_ticker - same ticker as an official contract, but a different contract
//   lookalike   - ticker imitates an official one (homoglyphs, "2", "NEW", "OFFICIAL"…)
//   unverified  - nobody has proven an official contract for this ticker yet
import { tickerKey, skeleton, bidiOverride, mixedScript } from "./normalize.mjs";
import { factories } from "./config.mjs";

const PAD = Object.fromEntries(factories.map((f) => [f.id, f.name]));
export const launchpadName = (id) => (id === "registry" ? "Issuer registry" : PAD[id] || id || null);

export const LABEL_TEXT = {
  official: "Official contract",
  same_ticker: "Not the official contract: same ticker as the official one",
  lookalike: "Not the official contract: ticker resembles an official one",
  unverified: "Unverified: no official contract proven for this ticker yet",
  unknown: "Not indexed yet",
  pending: "Indexed, reading its ticker",
};

export function makeLabels(db, { readToken = null } = {}) {
  const tok = db.prepare("SELECT * FROM tokens WHERE address = ?");
  const offBySkel = db.prepare(`SELECT o.*, t.symbol, t.name, t.decimals FROM official o LEFT JOIN tokens t ON t.address = o.address
    WHERE o.skel = ? ORDER BY o.tier ASC, o.since ASC`);
  const offByAddr = db.prepare("SELECT * FROM official WHERE address = ?");
  const countKey = db.prepare("SELECT COUNT(*) n FROM tokens WHERE key = ?");
  const countSkel = db.prepare("SELECT COUNT(*) n FROM tokens WHERE skel = ?");
  // addresses made to look like an official one: same first 4 and last 4 hex characters, different contract
  let offAddrs = [], offAt = 0;
  const allOff = db.prepare("SELECT o.address, t.symbol FROM official o LEFT JOIN tokens t ON t.address = o.address");
  function addressLookalike(a) {
    if (Date.now() - offAt > 60_000) { offAddrs = allOff.all(); offAt = Date.now(); }
    const o = offAddrs.find((x) => x.address !== a && x.address.slice(2, 6) === a.slice(2, 6) && x.address.slice(-4) === a.slice(-4));
    return o ? { address: o.address, symbol: o.symbol } : null;
  }

  const pub = (o) => o && ({
    address: o.address, symbol: o.symbol, name: o.name, tier: o.tier, source: o.source,
    x: o.x_handle || null, website: o.website || null,
  });

  // do two token names refer to the same thing? ("TeslaDog" ~ "Tesla", "Bullish Coin" !~ "Webull")
  const words = (s) => String(s || "").toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  function sameName(a, b) {
    const x = String(a || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), y = String(b || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (!x || !y) return true; // unknown name: don't excuse it
    if (x.includes(y)) return true; // the token's name contains the official name
    const wb = new Set(words(b));
    return words(a).some((w) => w.length >= 4 && wb.has(w)); // or shares a whole distinctive word with it
  }
  // how many tokens a launcher has made (capped): a launcher with dozens is a bot or a launchpad's shared wallet
  const launchesByCreator = db.prepare("SELECT COUNT(*) n FROM (SELECT 1 FROM tokens INDEXED BY tokens_creator WHERE creator = ? LIMIT 1000)");
  const firstOfKey = db.prepare("SELECT address, symbol, name, launchpad, block, ts, creator FROM tokens INDEXED BY tokens_key_block WHERE key = ? AND meta = 1 ORDER BY block ASC LIMIT 1");

  function forToken(address) {
    const a = String(address || "").toLowerCase();
    const t = tok.get(a);
    if (!t) { const al = addressLookalike(a); return { address: a, label: "unknown", text: LABEL_TEXT.unknown, ...(al && { addressLookalike: al }) }; }
    const base = {
      address: a, symbol: t.symbol, name: t.name, decimals: t.decimals, launchpad: t.launchpad, launchpadName: launchpadName(t.launchpad),
      block: t.block, ts: t.ts, tx: t.tx || null, creator: t.creator || null,
      mixedScript: !!t.mixed, bidiOverride: bidiOverride(t.symbol),
    };
    if (t.meta !== 1) return { ...base, label: t.meta === 0 ? "pending" : "unknown", text: t.meta === 0 ? LABEL_TEXT.pending : LABEL_TEXT.unknown };
    const mine = offByAddr.get(a);
    const al = mine ? null : addressLookalike(a);
    if (al) base.addressLookalike = al;
    const offs = offBySkel.all(t.skel);
    const sameKey = countKey.get(t.key).n;
    const sameSkel = countSkel.get(t.skel).n;
    if (mine) return { ...base, label: "official", text: LABEL_TEXT.official, official: pub({ ...mine, ...t }), sameTicker: sameKey - 1, lookalikes: sameSkel - sameKey };
    if (offs.length) {
      const o = offs.find((x) => x.key === t.key) || offs[0];
      const label = o.key === t.key ? "same_ticker" : "lookalike";
      const stockTickerOnly = o.tier === 0 && label === "same_ticker" && !sameName(t.name, o.name);
      return { ...base, label, text: LABEL_TEXT[label], official: pub(o), sameTicker: sameKey - 1, lookalikes: sameSkel - sameKey, ...(stockTickerOnly && { stockTickerOnly: true }) };
    }
    return { ...base, label: "unverified", text: LABEL_TEXT.unverified, official: null, sameTicker: sameKey - 1, lookalikes: sameSkel - sameKey };
  }

  // A contract outside the indexed launchpads (deployed directly): read its ticker live and compare it with the
  // official list. A plain-deployed "TSLA" is still not the official TSLA.
  const liveCache = new Map();
  async function forAddress(address) {
    const l = forToken(address);
    if (l.label !== "unknown" || l.symbol || !readToken) return l;
    const a = l.address;
    let t = liveCache.get(a);
    if (!t || Date.now() - t.at > 10 * 60_000) {
      t = { at: Date.now(), ...(await readToken(a).catch(() => null)) };
      liveCache.set(a, t);
      if (liveCache.size > 2000) liveCache.delete(liveCache.keys().next().value);
    }
    if (!t.symbol) return l;
    const key = tickerKey(t.symbol), skel = skeleton(t.symbol);
    const base = { ...l, symbol: t.symbol, name: t.name || null, indexed: false, mixedScript: mixedScript(t.symbol), bidiOverride: bidiOverride(t.symbol) };
    const offs = offBySkel.all(skel);
    if (!offs.length) return { ...base, label: "unverified", text: "Not from an indexed launchpad, and no official contract is proven for this ticker", official: null };
    const o = offs.find((x) => x.key === key) || offs[0];
    const label = o.key === key ? "same_ticker" : "lookalike";
    return { ...base, label, text: LABEL_TEXT[label], official: pub(o) };
  }

  // "which contract is the official $X?" (cached briefly: the token table is large and the DB is synchronous)
  const symCache = new Map();
  function forSymbol(symbol, opts = {}) {
    const k = `${symbol}|${opts.limit || 25}`, hit = symCache.get(k);
    if (hit && Date.now() - hit.at < 30_000) return hit.v;
    const v = forSymbolNow(symbol, opts);
    symCache.set(k, { at: Date.now(), v });
    if (symCache.size > 1000) symCache.delete(symCache.keys().next().value);
    return v;
  }
  function forSymbolNow(symbol, { limit = 25 } = {}) {
    const key = tickerKey(symbol), skel = skeleton(symbol);
    if (!key) return null;
    const offs = offBySkel.all(skel);
    const official = offs.find((o) => o.key === key) || null;
    const lookalikeOf = official ? null : offs[0] || null;
    const others = db.prepare(`SELECT address, symbol, name, launchpad, block, ts, mixed, creator FROM tokens INDEXED BY tokens_skel
      WHERE skel = ? AND +meta = 1 AND address NOT IN (SELECT address FROM official WHERE skel = ?)
      ORDER BY block DESC LIMIT ?`).all(skel, skel, limit);
    const counts = new Map();
    const launches = (c) => { if (!c) return null; if (!counts.has(c)) counts.set(c, launchesByCreator.get(c).n); return counts.get(c); };
    const f = firstOfKey.get(key);
    const first = f && !(official && f.address === official.address) ? { ...f, launchpadName: launchpadName(f.launchpad), creatorLaunches: launches(f.creator) } : null;
    const ref = official || lookalikeOf;
    return {
      query: symbol, key, skel, first,
      official: pub(official), officialForSimilarTicker: pub(lookalikeOf),
      sameTicker: countKey.get(key).n - (official ? 1 : 0),
      similar: countSkel.get(skel).n - countKey.get(key).n,
      others: others.map((o) => ({ ...o, mixed: !!o.mixed, launchpadName: launchpadName(o.launchpad), creatorLaunches: launches(o.creator), first: !!(first && o.address === first.address),
        label: ref ? (o.symbol && tickerKey(o.symbol) === ref.key ? "same_ticker" : "lookalike") : "unverified",
        ...(ref && ref.tier === 0 && !sameName(o.name, ref.name) && { stockTickerOnly: true }) })),
    };
  }

  return { forToken, forSymbol, forAddress };
}
