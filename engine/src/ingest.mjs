// Launch ingestor: backfills every launch contract from its first block, then tails new blocks.
// Each log is reduced to (token, creator) using the slot map in config/factories.json.
import { factories as allFactories } from "./config.mjs";
import { getMeta, setMeta, tx } from "./db.mjs";

// launches are read this many blocks behind the head, so a short reorg never leaves a ghost token in the index
const REORG_LAG = 40;
const asAddr = (word) => (word && /^0x0{24}[0-9a-f]{40}$/i.test(word) && !/^0x0{64}$/i.test(word) ? "0x" + word.slice(26).toLowerCase() : null);

export function readSlot(log, slot) {
  if (!slot || slot === "tx.from") return null;
  const m = /^(topic|data)(\d+)$/.exec(slot);
  if (!m) return null;
  const i = Number(m[2]);
  if (m[1] === "topic") return asAddr(log.topics[i]);
  const word = log.data.slice(2 + i * 64, 2 + (i + 1) * 64);
  return word.length === 64 ? asAddr("0x" + word) : null;
}

export function parseLaunch(log, f) {
  const token = readSlot(log, f.token);
  if (!token) return null;
  return {
    token, creator: readSlot(log, f.creator), launchpad: f.id,
    block: parseInt(log.blockNumber, 16), tx: log.transactionHash, logIndex: parseInt(log.logIndex, 16),
  };
}

export function makeIngestor(ctx, { factories = allFactories, chunk = 10_000_000, liveSpan = 5_000 } = {}) {
  const { db, rpc, log = () => {} } = ctx;
  const insert = db.prepare(`INSERT INTO tokens (address, launchpad, creator, block, tx, ts) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(address) DO NOTHING`);
  const tsCache = new Map();

  async function blockTs(n) {
    if (tsCache.has(n)) return tsCache.get(n);
    const b = await rpc.call("eth_getBlockByNumber", ["0x" + n.toString(16), false]);
    const ts = b ? parseInt(b.timestamp, 16) : 0;
    if (tsCache.size > 2000) tsCache.clear();
    tsCache.set(n, ts);
    return ts;
  }

  // logs carry no usable timestamp on this chain, so interpolate between the range's end blocks
  async function store(launches, from, to) {
    if (!launches.length) return 0;
    const [ta, tb] = [await blockTs(from), await blockTs(to)];
    const span = Math.max(1, to - from);
    let added = 0;
    tx(db, () => {
      for (const l of launches) {
        const ts = Math.round(ta + ((tb - ta) * (l.block - from)) / span);
        added += Number(insert.run(l.token, l.launchpad, l.creator, l.block, l.tx, ts).changes);
      }
    });
    return added;
  }

  // one pass of backfill for one factory: up to `chunk` blocks
  async function backfillStep(f, head) {
    const key = `cursor:${f.id}`;
    const from = Number(getMeta(db, key, f.fromBlock));
    if (from > head) return { done: true, added: 0 };
    const to = Math.min(from + chunk - 1, head);
    const logs = await rpc.getLogs({ address: f.address, topics: [f.topic0] }, from, to);
    const launches = logs.map((l) => parseLaunch(l, f)).filter(Boolean);
    const added = await store(launches, from, to);
    setMeta(db, key, to + 1);
    return { done: to >= head, added, logs: logs.length, from, to };
  }

  // The backfill target is fixed the first time we start; the live tail covers everything after it,
  // so both can run side by side without a gap or overlap.
  async function target() {
    let t = Number(getMeta(db, "backfill:target", 0));
    if (!t) { t = await rpc.blockNumber(); setMeta(db, "backfill:target", t); }
    return t;
  }

  async function backfillAll() {
    const head = await target();
    let total = 0;
    for (const f of factories) {
      for (;;) {
        const r = await backfillStep(f, head);
        total += r.added;
        if (r.logs !== undefined) log(`backfill ${f.id} ${r.from}-${r.to}: ${r.logs} logs, +${r.added}`);
        if (r.done) break;
      }
    }
    setMeta(db, "backfill:done", head);
    return total;
  }

  // live tail: all factories in one request (address list + topic list), from the lowest cursor
  async function tail() {
    const head = (await rpc.blockNumber()) - REORG_LAG;
    let from = Number(getMeta(db, "tail:cursor", 0));
    if (!from) from = (await target()) + 1;
    if (from > head) return 0;
    const to = Math.min(from + liveSpan - 1, head);
    const byKey = new Map(factories.map((f) => [`${f.address}|${f.topic0}`, f]));
    const logs = await rpc.getLogs({
      address: [...new Set(factories.map((f) => f.address))],
      topics: [[...new Set(factories.map((f) => f.topic0))]],
    }, from, to);
    const launches = [];
    for (const l of logs) {
      const f = byKey.get(`${l.address.toLowerCase()}|${l.topics[0].toLowerCase()}`);
      const p = f && parseLaunch(l, f);
      if (p) launches.push(p);
    }
    const added = await store(launches, from, to);
    setMeta(db, "tail:cursor", to + 1);
    setMeta(db, "tail:head", head);
    setMeta(db, "tail:at", Date.now());
    return added;
  }

  return { backfillStep, backfillAll, tail, target };
}
