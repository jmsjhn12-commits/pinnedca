// Market and safety signals for one contract, read on demand from the chain and cached.
// Everything here is a measured fact about a contract (pool depth, trades, holders, what a transfer does),
// shown so people can compare contracts that share a ticker. None of it decides "official".
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { MULTICALL3, BASE_TOKENS, factories } from "./config.mjs";
import { hex } from "./rpc.mjs";

export const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const IPFS_GATEWAY = (process.env.IPFS_GATEWAYS || "https://ipfs.filebase.io/ipfs/").split(",")[0];
const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b";
const V2_FACTORY = "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f";
const WETH = BASE_TOKENS.find((t) => t.symbol === "WETH").address;
const USDG = BASE_TOKENS.find((t) => t.symbol === "USDG").address;
const NATIVE = "0x0000000000000000000000000000000000000000";
const DEAD = new Set([NATIVE, "0x000000000000000000000000000000000000dead"]);

const T = {
  init: "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438",
  swapV4: "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f",
  pairCreated: "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9",
  swapV2: "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
};

const MC = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);
const ABI = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
  "function getTickBitmap(bytes32 poolId, int16 tick) view returns (uint256)",
  "function getTickLiquidity(bytes32 poolId, int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet)",
  "function getPair(address, address) view returns (address)",
  "function getReserves() view returns (uint112, uint112, uint32)",
  "function token0() view returns (address)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address, uint256) returns (bool)",
]);

const BLOCKS_PER_DAY = 820_000; // ~9.5 blocks/s
const MAX_TRANSFER_LOGS = 60_000;
const MAX_SWAP_LOGS = 40_000;
const topicAddr = (a) => "0x" + a.toLowerCase().slice(2).padStart(64, "0");
const wordAddr = (w) => "0x" + w.slice(-40).toLowerCase();
const words = (data) => (data || "0x").slice(2).match(/.{64}/g) || [];
const int256 = (w) => { const v = BigInt("0x" + w); return v >= 1n << 255n ? v - (1n << 256n) : v; };
const abs = (v) => (v < 0n ? -v : v);
const num = (v, dec) => Number(v) / 10 ** dec;

// quote assets we can price; others (stock tokens, other memes) are shown without a USD value
function quoteInfo(addr) {
  if (addr === NATIVE || addr === WETH) return { symbol: "ETH", decimals: 18, usd: "eth" };
  if (addr === USDG) return { symbol: "USDG", decimals: 6, usd: 1 };
  return null;
}

// Public URLs a launch carried in its transaction input or logs (self-declared by whoever launched it).
export function extractSocials(...hexBlobs) {
  const text = hexBlobs.filter(Boolean).map((h) => Buffer.from(h.replace(/^0x/, ""), "hex").toString("latin1")).join(" ");
  const runs = text.match(/[\x20-\x7e]{6,}/g) || [];
  const urls = new Set();
  for (const r of runs) for (const m of r.matchAll(/(?:https?:\/\/|ipfs:\/\/)[^\s"'<>\\]{3,200}/g)) urls.add(m[0].replace(/[),.;]+$/, ""));
  const out = { v: 2, x: null, xPost: false, xPostUrl: null, telegram: null, website: null, github: null, image: null, metadataUri: null };
  for (const u of urls) {
    let m;
    if ((m = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(\/status\/\d+)?/i.exec(u))) {
      if (!out.x && !/^(i|home|intent|share|search)$/i.test(m[1])) { out.x = m[1].toLowerCase(); out.xPost = !!m[2]; if (m[2]) out.xPostUrl = `https://x.com/${m[1]}${m[2]}`; }
    } else if ((m = /^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z0-9_+]{3,64})/i.exec(u))) { out.telegram ||= m[1]; }
    else if (/^ipfs:\/\//.test(u) || /\/ipfs\//.test(u)) { if (/\.(png|jpe?g|gif|webp)$/i.test(u) || !out.metadataUri) { if (/\.(png|jpe?g|gif|webp)$/i.test(u)) out.image ||= u; else out.metadataUri = u; } }
    else if (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(u)) out.image ||= u;
    else if (/^https?:\/\/(www\.)?github\.com\/[\w.-]+\/[\w.-]+/i.test(u)) out.github ||= u.slice(0, 160);
    else if (!out.website && /^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(u)) out.website = u.slice(0, 120);
  }
  return out;
}

export function makeMarket({ db, rpc, log = () => {}, ttlMs = 10 * 60_000, fetchImpl = fetch }) {
  db.exec(`CREATE TABLE IF NOT EXISTS market (address TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);
           CREATE TABLE IF NOT EXISTS socials (address TEXT PRIMARY KEY, json TEXT NOT NULL)`);
  const getTok = db.prepare("SELECT * FROM tokens WHERE address = ?");
  const getRow = db.prepare("SELECT json, at FROM market WHERE address = ?");
  const putRow = db.prepare("INSERT INTO market (address, json, at) VALUES (?, ?, ?) ON CONFLICT(address) DO UPDATE SET json = excluded.json, at = excluded.at");
  const getSoc = db.prepare("SELECT json FROM socials WHERE address = ?");
  const putSoc = db.prepare("INSERT OR REPLACE INTO socials (address, json) VALUES (?, ?)");
  const offByX = db.prepare("SELECT o.address, t.symbol FROM official o LEFT JOIN tokens t ON t.address = o.address WHERE lower(o.x_handle) = ?");
  const launchers = new Set(factories.map((f) => f.address));

  const ethCall = async (to, data) => rpc.call("eth_call", [{ to, data }, "latest"]);
  async function multicall(calls) {
    const data = encodeFunctionData({ abi: MC, functionName: "aggregate3", args: [calls.map((c) => ({ target: c.to, allowFailure: true, callData: c.data }))] });
    return decodeFunctionResult({ abi: MC, functionName: "aggregate3", data: await ethCall(MULTICALL3, data) });
  }
  const enc = (fn, args = []) => encodeFunctionData({ abi: ABI, functionName: fn, args });
  const dec = (fn, r) => (r.success && r.returnData !== "0x" ? decodeFunctionResult({ abi: ABI, functionName: fn, data: r.returnData }) : null);

  // ETH price in USDG, from the deepest native/WETH-USDG v4 pool (found once, priced every refresh)
  let ethPools = null, ethUsd = { v: null, at: 0 };
  async function ethPrice(head) {
    if (Date.now() - ethUsd.at < 5 * 60_000 && ethUsd.v) return ethUsd.v;
    try {
      if (!ethPools) {
        const found = [];
        for (const base of [NATIVE, WETH]) {
          const logs = await rpc.getLogs({ address: POOL_MANAGER, topics: [T.init, null, topicAddr(base), topicAddr(USDG)] }, Math.max(0, head - 40_000_000), head);
          for (const l of logs) found.push(l.topics[1]);
        }
        ethPools = found;
      }
      if (!ethPools.length) return null;
      const res = await multicall(ethPools.flatMap((id) => [{ to: STATE_VIEW, data: enc("getSlot0", [id]) }, { to: STATE_VIEW, data: enc("getLiquidity", [id]) }]));
      let best = null;
      ethPools.forEach((id, i) => {
        const s = dec("getSlot0", res[i * 2]), L = dec("getLiquidity", res[i * 2 + 1]);
        if (!s || !L) return;
        const p = (Number(s[0]) / 2 ** 96) ** 2; // USDG raw per ETH raw (ETH is currency0, the lower address)
        const price = p * 10 ** (18 - 6);
        if (!best || L > best.L) best = { L, price };
      });
      if (best && best.price > 1 && best.price < 1e6) ethUsd = { v: best.price, at: Date.now() };
    } catch (e) { log("market: eth price", e.message); }
    return ethUsd.v;
  }

  const quoteCache = new Map(); // address -> { usd, decimals, symbol, at }
  const quotePools = new Map(); // address -> [{ id, base, mineIs0 }] (pool ids never change, so found once)
  async function quoteUsd(addr, head, ethUsdV) {
    const hit = quoteCache.get(addr);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit;
    const tok = getTok.get(addr);
    const decimals = tok?.decimals ?? 18, symbol = tok?.symbol || null;
    let best = null;
    // only issuer tokens (stock tokens) are priced as a quote: pricing every meme pairing would cost minutes per lookup
    if (tok?.launchpad !== "registry") { const out = { usd: null, decimals, symbol, at: Date.now() }; quoteCache.set(addr, out); return out; }
    try {
      const me = topicAddr(addr);
      let ids = quotePools.get(addr);
      if (!ids) {
        ids = [];
        for (const base of [NATIVE, WETH, USDG]) {
          const lowFirst = base < addr;
          const topics = lowFirst ? [T.init, null, topicAddr(base), me] : [T.init, null, me, topicAddr(base)];
          const logs = await rpc.getLogs({ address: POOL_MANAGER, topics }, Math.max(0, head - 60_000_000), head).catch(() => []);
          for (const l of logs.slice(-10)) ids.push({ id: l.topics[1], base, mineIs0: !lowFirst });
        }
        quotePools.set(addr, ids);
      }
      if (ids.length) {
        const res = await multicall(ids.flatMap((x) => [{ to: STATE_VIEW, data: enc("getSlot0", [x.id]) }, { to: STATE_VIEW, data: enc("getLiquidity", [x.id]) }]));
        ids.forEach((x, i) => {
          const s0 = dec("getSlot0", res[i * 2]), L = dec("getLiquidity", res[i * 2 + 1]);
          if (!s0 || !L) return;
          const q = quoteInfo(x.base), sq = Number(s0[0]) / 2 ** 96;
          const raw = x.mineIs0 ? sq * sq : sq ? 1 / (sq * sq) : 0;
          const inBase = raw * 10 ** (decimals - q.decimals);
          const usd = q.usd === "eth" ? (ethUsdV ? inBase * ethUsdV : null) : inBase;
          if (usd != null && (!best || L > best.L)) best = { L, usd };
        });
      }
    } catch (e) { log("market: quote price", e.message); }
    const out = { usd: best?.usd ?? null, decimals, symbol, at: Date.now() };
    quoteCache.set(addr, out);
    return out;
  }

  async function discoverPools(t, head) {
    const pools = new Map(); // key -> pool
    const addV4 = (l) => {
      const w = words(l.data);
      const c0 = wordAddr(l.topics[2]), c1 = wordAddr(l.topics[3]);
      pools.set(l.topics[1], { kind: "v4", id: l.topics[1], currency0: c0, currency1: c1, fee: parseInt(w[0] || "0", 16), tickSpacing: Number(int256(w[1] || "0".repeat(64))), hooks: wordAddr(w[2] || "0".repeat(64)), block: parseInt(l.blockNumber, 16) });
    };
    const me = topicAddr(t.address);
    if (t.tx) {
      const rc = await rpc.call("eth_getTransactionReceipt", [t.tx]).catch(() => null);
      for (const l of rc?.logs || []) {
        if (l.address.toLowerCase() === POOL_MANAGER && l.topics[0] === T.init && (l.topics[2] === me || l.topics[3] === me)) addV4(l);
        if (l.address.toLowerCase() === V2_FACTORY && l.topics[0] === T.pairCreated && (l.topics[1] === me || l.topics[2] === me))
          pools.set(wordAddr(words(l.data)[0]), { kind: "v2", id: wordAddr(words(l.data)[0]), quoteAddr: l.topics[1] === me ? wordAddr(l.topics[2]) : wordAddr(l.topics[1]), block: parseInt(l.blockNumber, 16) });
      }
    }
    // pools created after launch (graduation from a bonding curve, or later listings)
    // issuer (stock) tokens have no launch block: look at recent history instead
    const from = t.launchpad === "registry" || !t.block ? Math.max(0, head - 60_000_000) : t.block;
    const to = t.launchpad === "registry" || !t.block ? head : Math.min(head, from + 8_000_000);
    for (const topics of [[T.init, null, me], [T.init, null, null, me]]) {
      const logs = await rpc.getLogs({ address: POOL_MANAGER, topics }, from, to).catch(() => []);
      for (const l of logs) if (!pools.has(l.topics[1])) addV4(l);
    }
    const quotes = [WETH, USDG];
    const pairs = await multicall(quotes.map((q) => ({ to: V2_FACTORY, data: enc("getPair", [t.address, q]) })));
    pairs.forEach((r, i) => {
      const p = dec("getPair", r)?.toLowerCase();
      if (p && p !== NATIVE && !pools.has(p)) pools.set(p, { kind: "v2", id: p, quoteAddr: quotes[i], block: null });
    });
    // most useful first: pools against ETH/USDG, then stock tokens, then the rest; at most 4 are measured
    const rank = (p) => { const q = p.kind === "v2" ? p.quoteAddr : p.currency0 === t.address ? p.currency1 : p.currency0; return quoteInfo(q) ? 0 : getTok.get(q)?.launchpad === "registry" ? 1 : 2; };
    const all = [...pools.values()].sort((a, b) => rank(a) - rank(b) || (b.block || 0) - (a.block || 0));
    all.total = pools.size;
    return all;
  }

  // Real token amounts in a v4 pool: walk every initialized tick and add up what each price band holds.
  // (In-range "virtual" reserves overstate single-sided launch positions several times over.)
  const MAX_TICK = 887272;
  const sqrtAt = (tick) => Math.pow(1.0001, tick / 2);
  async function v4Reserves(p, tickNow, L) {
    const sp = p.tickSpacing;
    if (!sp || sp <= 0) return null;
    const lo = Math.floor(Math.floor(-MAX_TICK / sp) / 256), hi = Math.floor(Math.floor(MAX_TICK / sp) / 256);
    if (hi - lo > 2200) return null; // very small spacing: too many words to read
    const wordsIdx = []; for (let i = lo; i <= hi; i++) wordsIdx.push(i);
    const ticks = [];
    for (let i = 0; i < wordsIdx.length; i += 300) {
      const part = wordsIdx.slice(i, i + 300);
      const res = await multicall(part.map((w) => ({ to: STATE_VIEW, data: enc("getTickBitmap", [p.id, w]) })));
      res.forEach((r, j) => {
        const bm = dec("getTickBitmap", r);
        if (!bm) return;
        for (let b = 0; b < 256; b++) if ((bm >> BigInt(b)) & 1n) ticks.push((part[j] * 256 + b) * sp);
      });
      if (ticks.length > 600) return null;
    }
    if (!ticks.length) return { amount0: 0, amount1: 0 };
    const nets = await multicall(ticks.map((tk) => ({ to: STATE_VIEW, data: enc("getTickLiquidity", [p.id, tk]) })));
    const net = new Map(ticks.map((tk, i) => [tk, Number(dec("getTickLiquidity", nets[i])?.[1] ?? 0n)]));
    const sorted = ticks.slice().sort((a, b) => a - b);
    const sP = sqrtAt(tickNow);
    let a0 = 0, a1 = 0;
    // upward: token0 sits above the current price
    let liq = Number(L), lowS = sP;
    for (const tk of sorted.filter((x) => x > tickNow)) { const hiS = sqrtAt(tk); if (liq > 0) a0 += liq * (1 / lowS - 1 / hiS); liq += net.get(tk); lowS = hiS; }
    // downward: token1 sits below it
    liq = Number(L); let hiS = sP;
    for (const tk of sorted.filter((x) => x <= tickNow).reverse()) { const loS = sqrtAt(tk); if (liq > 0) a1 += liq * (hiS - loS); liq -= net.get(tk); hiS = loS; }
    return { amount0: Math.max(0, a0), amount1: Math.max(0, a1) };
  }

  async function depth(t, pools, ethUsdV, head) {
    const calls = [];
    for (const p of pools) {
      if (p.kind === "v4") calls.push({ to: STATE_VIEW, data: enc("getSlot0", [p.id]) }, { to: STATE_VIEW, data: enc("getLiquidity", [p.id]) });
      else calls.push({ to: p.id, data: enc("getReserves") }, { to: p.id, data: enc("token0") });
    }
    const res = calls.length ? await multicall(calls) : [];
    const dTok = t.decimals ?? 18;
    for (const [i, p] of pools.entries()) {
      const a = res[i * 2], b = res[i * 2 + 1];
      if (p.kind === "v4") {
        const s = dec("getSlot0", a), L = dec("getLiquidity", b);
        if (!s || L == null) continue;
        const sqrtP = Number(s[0]) / 2 ** 96, Ln = Number(L);
        const mineIs0 = p.currency0 === t.address;
        const quote = mineIs0 ? p.currency1 : p.currency0;
        let q = quoteInfo(quote);
        if (!q) { const o = await quoteUsd(quote, head, ethUsdV); q = o.usd != null ? { symbol: o.symbol || quote, decimals: o.decimals, usd: o.usd } : null; p.quote = o.symbol || quote; }
        else p.quote = q.symbol;
        p.q = q;
        const raw0 = sqrtP ? Ln / sqrtP : 0, raw1 = Ln * sqrtP; // in-range virtual reserves (raw units)
        if (q) {
          const qd = q.decimals;
          const priceRaw = mineIs0 ? sqrtP ** 2 : sqrtP ? 1 / sqrtP ** 2 : 0; // quote raw per token raw
          p.price = priceRaw * 10 ** (dTok - qd);
          p.depthQuote = (mineIs0 ? raw1 : raw0) / 10 ** qd;
        }
        p.lpFee = Number(s[3]);
        try {
          const real = await v4Reserves(p, Number(s[1]), L);
          if (real) { p.reserveToken = (mineIs0 ? real.amount0 : real.amount1) / 10 ** dTok; p.reserveQuote = (mineIs0 ? real.amount1 : real.amount0) / 10 ** (q?.decimals ?? 18); }
        } catch (e) { log("market: ticks", e.message); }
      } else {
        const r = dec("getReserves", a), t0 = dec("token0", b)?.toLowerCase();
        if (!r || !t0) continue;
        const mineIs0 = t0 === t.address;
        p.currency0 = t0;
        const q = quoteInfo(p.quoteAddr);
        p.quote = q?.symbol || p.quoteAddr;
        p.q = q;
        const rTok = Number(mineIs0 ? r[0] : r[1]), rQ = Number(mineIs0 ? r[1] : r[0]);
        if (q && rTok) { p.price = (rQ / 10 ** q.decimals) / (rTok / 10 ** dTok); p.depthQuote = rQ / 10 ** q.decimals; }
        p.reserveToken = rTok / 10 ** dTok; p.reserveQuote = q ? rQ / 10 ** q.decimals : null;
      }
      const toUsd = p.q ? (p.q.usd === "eth" ? ethUsdV : p.q.usd) : null;
      if (toUsd != null && p.price != null) {
        p.priceUsd = p.price * toUsd;
        p.liquidityUsd = p.reserveQuote != null ? p.reserveQuote * toUsd + (p.reserveToken || 0) * p.priceUsd : 2 * p.depthQuote * toUsd;
      }
    }
  }

  async function volume(t, pools, head, ethUsdV) {
    let swaps = 0, volUsd = 0, priced = false, capped = false, last = null;
    const from = head - BLOCKS_PER_DAY;
    for (const p of pools) {
      const filter = p.kind === "v4" ? { address: POOL_MANAGER, topics: [T.swapV4, p.id] } : { address: p.id, topics: [T.swapV2] };
      const logs = await rpc.getLogs(filter, Math.max(from, p.block || 0), head, { maxLogs: MAX_SWAP_LOGS, deadline: Date.now() + 20_000 })
        .catch((e) => { if (e.budget) capped = true; return []; });
      if (logs.length >= MAX_SWAP_LOGS) capped = true;
      swaps += logs.length;
      for (const l of logs) last = Math.max(last || 0, parseInt(l.blockNumber, 16));
      const q = p.q ? p.q.decimals : null;
      const toUsd = p.q ? (p.q.usd === "eth" ? ethUsdV : p.q.usd) : null;
      if (q == null || toUsd == null) continue;
      priced = true;
      for (const l of logs.slice(0, MAX_SWAP_LOGS)) {
        const w = words(l.data);
        let qAmt;
        if (p.kind === "v4") { const quoteIs0 = p.currency0 !== t.address; qAmt = abs(int256(quoteIs0 ? w[0] : w[1])); }
        else { const quoteIs0 = p.currency0 !== t.address; qAmt = quoteIs0 ? BigInt("0x" + w[0]) + BigInt("0x" + w[2]) : BigInt("0x" + w[1]) + BigInt("0x" + w[3]); }
        volUsd += num(qAmt, q) * toUsd;
      }
    }
    return { swaps24h: swaps, volume24hUsd: priced ? volUsd : null, capped, lastSwapBlock: last };
  }

  async function holders(t, pools, head) { // pools: the measured ones (their addresses are excluded)
    const bal = new Map();
    let n = 0, capped = false;
    // launch forensics: who received tokens from a pool, curve or launcher in the first ~30s (blocks are ~0.1s apart)
    const EARLY_BLOCKS = 300;
    const sources = new Set([POOL_MANAGER, ...launchers, t.address, ...pools.filter((p) => p.kind === "v2").map((p) => p.id), ...pools.map((p) => p.hooks).filter(Boolean)]);
    const creatorAddr = (t.creator || t.sender || "").toLowerCase() || null;
    const launchTx = (t.tx || "").toLowerCase();
    const early = []; let creatorIn = 0n, creatorOut = 0n;
    const deadline = Date.now() + 25_000;
    const step = 20_000_000; // getLogs splits the range itself when a token is busy
    for (let from = t.block || 0; from <= head && !capped; from += step) {
      const budget = { maxLogs: MAX_TRANSFER_LOGS - n, deadline };
      const logs = await rpc.getLogs({ address: t.address, topics: [T.transfer] }, from, Math.min(head, from + step - 1), budget)
        .catch((e) => { if (!e.budget) throw e; capped = true; return []; });
      for (const l of logs) {
        if (l.topics.length < 3) continue;
        const a = wordAddr(l.topics[1]), b = wordAddr(l.topics[2]), v = BigInt(l.data && l.data !== "0x" ? l.data.slice(0, 66) : "0x0");
        bal.set(a, (bal.get(a) || 0n) - v); bal.set(b, (bal.get(b) || 0n) + v);
        if (creatorAddr) { if (b === creatorAddr) creatorIn += v; if (a === creatorAddr) creatorOut += v; }
        const blk = Number(l.blockNumber), txh = (l.transactionHash || "").toLowerCase();
        // the supply minted in the creation tx lands in the launchpad's curve or pool: a source, not a holder
        if (a === NATIVE && txh === launchTx && b !== creatorAddr) sources.add(b);
        if (t.block && blk <= t.block + EARLY_BLOCKS && early.length < 20_000) early.push({ from: a, to: b, v, tx: txh, block: blk });
      }
      n += logs.length;
      if (n > MAX_TRANSFER_LOGS || Date.now() > deadline) capped = true;
    }
    const excluded = new Set([...DEAD, ...sources, POOL_MANAGER, ...launchers, ...pools.map((p) => p.hooks).filter(Boolean), ...pools.filter((p) => p.kind === "v2").map((p) => p.id), t.address]);
    const list = [...bal].filter(([a, v]) => v > 0n && !excluded.has(a)).sort((x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0));
    const supplyRaw = dec("totalSupply", (await multicall([{ to: t.address, data: enc("totalSupply") }]))[0]) ?? null;
    const top10 = list.slice(0, 10).reduce((s, [, v]) => s + v, 0n);
    const pct = (v) => (supplyRaw && supplyRaw > 0n ? Number((v * 100000n) / supplyRaw) / 1000 : null);
    const creator = t.creator ? bal.get(t.creator.toLowerCase()) || 0n : null;
    const launch = supplyRaw && t.block ? await launchForensics(t, netBuys(early, sources, launchTx), bal, creatorAddr, creatorIn, creatorOut, pct).catch(() => null) : null;
    return {
      launch,
      holders: list.length, holdersCapped: capped, transfers: n,
      top10Pct: pct(top10), creatorPct: creator != null ? pct(creator > 0n ? creator : 0n) : null,
      totalSupply: supplyRaw != null ? num(supplyRaw, t.decimals ?? 18) : null,
      topHolder: list[0]?.[0] || null, topBalance: list[0]?.[1] ?? null,
    };
  }

  // Who got the supply at launch: creation-tx buyers (bundled into the launch itself), multi-wallet buy transactions,
  // first-block snipers, how much of it they still hold, how fresh their wallets are, and how much the creator sent out.
  // Per transaction that moves tokens out of a source: the wallets that end up with more and pass nothing on.
  // Routers, hooks and curves receive and forward inside the same tx, so they drop out.
  function netBuys(raw, sources, launchTx) {
    const byTx = new Map();
    for (const e of raw) { const g = byTx.get(e.tx) || []; g.push(e); byTx.set(e.tx, g); }
    const out = [];
    for (const [tx, g] of byTx) {
      if (!g.some((e) => sources.has(e.from) || e.from === NATIVE)) continue; // wallet-to-wallet: not a buy
      const senders = new Set(g.map((e) => e.from)), net = new Map();
      for (const e of g) { net.set(e.to, (net.get(e.to) || 0n) + e.v); net.set(e.from, (net.get(e.from) || 0n) - e.v); }
      for (const [w, v] of net) if (v > 0n && !senders.has(w) && !sources.has(w) && !DEAD.has(w)) out.push({ to: w, v, tx, block: g[0].block });
    }
    return out;
  }
  async function launchForensics(t, early, bal, creatorAddr, creatorIn, creatorOut, pct) {
    early = early.filter((e) => (pct(e.v) ?? 0) >= 0.001); // dust left in helpers is not a buy
    const sum = (xs) => xs.reduce((s, e) => s + e.v, 0n);
    const launchTx = (t.tx || "").toLowerCase();
    const devBuy = early.filter((e) => e.tx === launchTx && e.to === creatorAddr);
    const inCreation = early.filter((e) => e.tx === launchTx && e.to !== creatorAddr);
    const byTx = new Map();
    for (const e of early) if (e.tx !== launchTx) { const g = byTx.get(e.tx) || []; g.push(e); byTx.set(e.tx, g); }
    const multi = [...byTx.values()].filter((g) => new Set(g.map((e) => e.to)).size >= 2).flat();
    const firstBlock = early.filter((e) => e.block === t.block && e.tx !== launchTx);
    const buyers = new Map();
    for (const e of early) if (e.to !== creatorAddr) buyers.set(e.to, (buyers.get(e.to) || 0n) + e.v);
    let held = 0n;
    for (const [w, v] of buyers) { const b = bal.get(w) || 0n; held += b > 0n ? (b < v ? b : v) : 0n; }
    // fresh wallets: the 12 biggest early buyers, by how many transactions they have ever sent
    const top = [...buyers].sort((a, b) => (b[1] > a[1] ? 1 : -1)).slice(0, 12).map(([w]) => w);
    let fresh = 0, checked = 0;
    for (const w of top) {
      const nonce = await rpc.call("eth_getTransactionCount", [w, "latest"]).catch(() => null);
      if (nonce == null) continue;
      checked++; if (Number(nonce) <= 3) fresh++;
    }
    const uniq = (xs) => new Set(xs.map((e) => e.to)).size;
    return {
      windowSec: 30, buyers: buyers.size, boughtPct: pct(sum(early.filter((e) => e.to !== creatorAddr))), stillHeldPct: pct(held),
      devBuyPct: devBuy.length ? pct(sum(devBuy)) : 0,
      creationTxBuyers: uniq(inCreation), creationTxPct: pct(sum(inCreation)),
      bundleTxs: new Set(multi.map((e) => e.tx)).size, bundledBuyers: uniq(multi), bundledPct: pct(sum(multi)),
      firstBlockBuyers: uniq(firstBlock), firstBlockPct: pct(sum(firstBlock)),
      freshChecked: checked, fresh,
      creatorReceivedPct: creatorIn > 0n ? pct(creatorIn) : 0, creatorSentPct: creatorIn > 0n ? Math.min(100, Number((creatorOut * 1000n) / creatorIn) / 10) : null,
    };
  }

  // Simulates two transfers from a real holder with eth_call (nothing is sent): to a fresh wallet, and into the pool,
  // where a sell starts. A revert, or less arriving than was sent, is reported as measured.
  async function transferTest(t, pools, h) {
    if (!h.topHolder || !h.topBalance) return { ran: false, reason: "no holder to simulate from" };
    const amt = h.topBalance / 100n > 0n ? h.topBalance / 100n : h.topBalance;
    const sink = "0x" + "5e11".repeat(10);
    // only test the pool leg against a pool that holds liquidity: empty pairs of tokens still on a launchpad curve
    // reject transfers by design until graduation, which would read as a false alarm
    const funded = pools.filter((p) => (p.reserveToken || 0) > 0 || (p.liquidityUsd || 0) > 0);
    const pool = funded.find((p) => p.kind === "v2")?.id || (funded.some((p) => p.kind === "v4") ? POOL_MANAGER : null);
    const calls = [
      { target: t.address, allowFailure: true, callData: enc("balanceOf", [sink]) },
      { target: t.address, allowFailure: true, callData: enc("transfer", [sink, amt]) },
      { target: t.address, allowFailure: true, callData: enc("balanceOf", [sink]) },
    ];
    if (pool) calls.push(
      { target: t.address, allowFailure: true, callData: enc("balanceOf", [pool]) },
      { target: t.address, allowFailure: true, callData: enc("transfer", [pool, amt]) },
      { target: t.address, allowFailure: true, callData: enc("balanceOf", [pool]) },
    );
    const code = await rpc.call("eth_getCode", [MULTICALL3, "latest"]);
    const data = encodeFunctionData({ abi: MC, functionName: "aggregate3", args: [calls] });
    let res;
    try {
      const raw = await rpc.call("eth_call", [{ to: h.topHolder, data }, "latest", { [h.topHolder]: { code } }]);
      res = decodeFunctionResult({ abi: MC, functionName: "aggregate3", data: raw });
    } catch (e) { return { ran: false, reason: "simulation not available: " + e.message.slice(0, 80) }; }
    const big = (r) => (r.success && r.returnData.length >= 66 ? BigInt(r.returnData.slice(0, 66)) : null);
    const leg = (i) => {
      const before = big(res[i]), okT = res[i + 1].success, after = big(res[i + 2]);
      if (!okT) return { ok: false, receivedPct: 0 };
      if (before == null || after == null) return { ok: true, receivedPct: null };
      return { ok: true, receivedPct: Number(((after - before) * 10000n) / amt) / 100 };
    };
    return { ran: true, toWallet: leg(0), toPool: pool ? leg(3) : null };
  }

  async function socialsFor(t) {
    const hit = getSoc.get(t.address);
    if (hit) { const j = JSON.parse(hit.json); if (j.v === 2 || (!j.xPost && !j.website)) return j; } // older rows lack the post URL and repo
    let s = { v: 2, x: null, xPost: false, xPostUrl: null, telegram: null, website: null, github: null, image: null, metadataUri: null };
    let complete = true;
    if (t.tx) {
      const [tx, rc] = await Promise.all([rpc.call("eth_getTransactionByHash", [t.tx]).catch(() => null), rpc.call("eth_getTransactionReceipt", [t.tx]).catch(() => null)]);
      if (!tx || !rc) complete = false;
      s = extractSocials(tx?.input, ...(rc?.logs || []).filter((l) => (l.data || "").length > 400).map((l) => l.data));
      // metadata JSON on IPFS (Doppler/Klik style) when the calldata had no links
      if (!s.x && !s.website && s.metadataUri) {
        try {
          const cid = s.metadataUri.replace(/^ipfs:\/\//, "").replace(/^.*\/ipfs\//, "");
          if (!/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})(\/[\w.\-\/]{0,200})?$/.test(cid)) throw new Error("not a CID");
          const r = await fetchImpl(`${IPFS_GATEWAY}${cid}`, { signal: AbortSignal.timeout(8000) });
          if (!r.ok) { complete = false; throw new Error(`gateway ${r.status}`); }
          const len = Number(r.headers.get("content-length") || 0);
          if (len && len < 200_000 && /json|text/.test(r.headers.get("content-type") || "")) {
            const j = JSON.parse(await r.text());
            const more = extractSocials("0x" + Buffer.from(JSON.stringify(j)).toString("hex"));
            s = { ...s, ...Object.fromEntries(Object.entries(more).filter(([, v]) => v)) };
          }
        } catch (e) { if (e?.name === "TimeoutError" || /fetch failed/.test(String(e?.message))) complete = false; /* else: not JSON, keep what we have */ }
      }
    }
    if (complete) putSoc.run(t.address, JSON.stringify(s));
    return s;
  }

  async function compute(address, lite) {
    const t = getTok.get(address);
    if (!t) return null;
    const head = await rpc.blockNumber();
    const ethUsdV = await ethPrice(head);
    const found = await discoverPools(t, head);
    // drop empty v4 pools (spam pairs with no liquidity) before choosing the 4 to measure
    const v4 = found.filter((p) => p.kind === "v4").slice(0, 80);
    if (v4.length) {
      const liq = await multicall(v4.map((p) => ({ to: STATE_VIEW, data: enc("getLiquidity", [p.id]) })));
      v4.forEach((p, i) => { p.L = dec("getLiquidity", liq[i]) ?? 0n; });
    }
    const live = found.filter((p) => p.kind === "v2" || (p.L ?? 0n) > 0n);
    const pools = (live.length ? live : found).slice(0, 4);
    await depth(t, pools, ethUsdV, head);
    const vol = await volume(t, pools, head, ethUsdV);
    const issuer = t.launchpad === "registry";
    if (lite) {
      const best = pools.filter((p) => p.liquidityUsd > 0).sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0] || null;
      return { address, lite: true, asOfBlock: head, at: Date.now(), issuer, poolsFound: found.length, priceUsd: best?.priceUsd ?? null,
        liquidityUsd: pools.some((p) => p.liquidityUsd != null) ? pools.reduce((s, p) => s + (p.liquidityUsd || 0), 0) : null, ...vol };
    }
    // issuer tokens (stock tokens, WETH, USDG) have millions of transfers and are not launch-style tokens: skip the replay
    const h = issuer ? { skipped: true } : await holders(t, pools, head).catch((e) => ({ error: e.message }));
    let transfer = { ran: false, reason: "issuer token" };
    if (!issuer) {
      if (h.topHolder) transfer = await transferTest(t, pools, h);
      else {
        // every token sits in the pool (or a curve): simulate the wallet transfer from the pool contract itself
        const src = pools.find((p) => p.kind === "v2" && (p.reserveToken || 0) > 0)?.id || (pools.some((p) => p.kind === "v4" && (p.reserveToken || 0) > 0) ? POOL_MANAGER : null);
        const b = src ? dec("balanceOf", (await multicall([{ to: t.address, data: enc("balanceOf", [src]) }]))[0]) : null;
        transfer = src && b ? { ...(await transferTest(t, [], { topHolder: src, topBalance: b })), from: "pool" } : { ran: false, reason: "no holder to simulate from" };
      }
    }
    const socials = await socialsFor(t).catch(() => null);
    // a contract that self-declares the X account of a different official contract
    const borrowed = socials?.x ? offByX.all(socials.x).filter((o) => o.address !== address).map((o) => ({ address: o.address, symbol: o.symbol })) : [];
    const best = pools.filter((p) => p.liquidityUsd > 0).sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0] || null;
    return {
      address, asOfBlock: head, at: Date.now(), ethUsd: ethUsdV, poolsFound: found.length,
      pools: pools.map((p) => ({ kind: p.kind, id: p.id, quote: p.quote || null, reserveToken: p.reserveToken ?? null, reserveQuote: p.reserveQuote ?? null, hooks: p.hooks && p.hooks !== NATIVE ? p.hooks : null,
        priceUsd: p.priceUsd ?? null, price: p.price ?? null, liquidityUsd: p.liquidityUsd ?? null, lpFee: p.lpFee ?? null })),
      priceUsd: best?.priceUsd ?? null,
      liquidityUsd: pools.some((p) => p.liquidityUsd != null) ? pools.reduce((s, p) => s + (p.liquidityUsd || 0), 0) : null,
      unpricedQuotes: [...new Set(pools.filter((p) => p.liquidityUsd == null && p.quote).map((p) => p.quote))],
      marketCapUsd: best?.priceUsd != null && h.totalSupply != null ? best.priceUsd * h.totalSupply : null,
      ...vol,
      issuer, launch: h.launch ?? null, holders: h.holders ?? null, holdersCapped: !!h.holdersCapped, top10Pct: h.top10Pct ?? null, creatorPct: h.creatorPct ?? null,
      transfer, socials, socialsBorrowedFrom: borrowed,
    };
  }

  const inflight = new Map();
  let running = 0;
  const waiters = [];
  async function slot(fn) {
    if (waiters.length >= 20) throw Object.assign(new Error("busy measuring other contracts, try again in a minute"), { status: 503 });
    if (running >= 2) await new Promise((r) => waiters.push(r));
    running++;
    try { return await fn(); } finally { running--; waiters.shift()?.(); }
  }

  // lite = pools, liquidity and 24h trades only (for comparing many contracts); a full row also answers a lite request.
  // A measurement up to a day old is answered at once, marked stale, and re-measured in the background:
  // each one costs 15-50 public RPC reads (10-40 s), and a number with its age beats a spinner.
  const STALE_MS = 24 * 3600_000;
  function measure(a, lite) {
    const key = lite ? a + ":lite" : a;
    if (inflight.has(key)) return inflight.get(key);
    const p = slot(() => compute(a, lite)).then((m) => { if (m) putRow.run(key, JSON.stringify(m), Date.now()); return m; }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  async function get(address, { fresh = false, lite = false } = {}) {
    const a = String(address).toLowerCase();
    let stale = null;
    for (const k of lite ? [a, a + ":lite"] : [a]) {
      const row = getRow.get(k);
      if (!row || fresh) continue;
      const age = Date.now() - row.at;
      if (age < ttlMs) return { ...JSON.parse(row.json), cached: true };
      if (age < STALE_MS && (!stale || row.at > stale.at)) stale = row;
    }
    if (stale) {
      if (waiters.length < 10) measure(a, lite).catch(() => {});
      return { ...JSON.parse(stale.json), cached: true, stale: true, measuredAt: stale.at };
    }
    return measure(a, lite);
  }
  // background warm-up (popular tickers): only when nobody is waiting for a measurement
  const idle = () => running === 0 && waiters.length === 0;
  const fresh = (address) => { const r = getRow.get(address) || getRow.get(address + ":lite"); return !!r && Date.now() - r.at < ttlMs; };

  return { socials: async (a) => { const t = getTok.get(a.toLowerCase()); return t ? socialsFor(t) : null; }, get, idle, fresh, extractSocials, quoteUsd };
}
