// For every launch contract in config/factories.json, read a few real launch logs and work out
// which topic/data word holds the new token (a contract with symbol()) and which holds the creator (an EOA).
// Usage: node scripts/discover-slots.mjs [--write]
import { readFileSync, writeFileSync } from "node:fs";

const RPC = process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const FILE = new URL("../config/factories.json", import.meta.url);
const cfg = JSON.parse(readFileSync(FILE, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let id = 0;
async function rpc(method, params) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    if (r.status === 429) { await sleep(1000 * (i + 1)); continue; }
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    await sleep(250);
    return j.result;
  }
  throw new Error("rate limited");
}

const hex = (n) => "0x" + n.toString(16);
const asAddr = (word) => (/^0x0{24}[0-9a-f]{40}$/i.test(word) && !/^0x0{64}$/.test(word) ? "0x" + word.slice(26).toLowerCase() : null);

function decodeString(ret) {
  if (!ret || ret === "0x") return null;
  try {
    const b = Buffer.from(ret.slice(2), "hex");
    if (b.length >= 96) { const len = Number(b.readBigUInt64BE(56)); return b.subarray(64, 64 + len).toString("utf8"); }
    return b.toString("utf8").replace(/\0+$/, "");
  } catch { return null; }
}

async function firstLogs(f, head) {
  let from = f.fromBlock;
  let span = 2_000_000;
  while (from < head) {
    const to = Math.min(from + span, head);
    try {
      const logs = await rpc("eth_getLogs", [{ address: f.address, topics: [f.topic0], fromBlock: hex(from), toBlock: hex(to) }]);
      if (logs.length) return logs.slice(-3);
      from = to + 1;
    } catch (e) {
      if (span > 1000) { span = Math.floor(span / 10); continue; }
      throw e;
    }
  }
  return [];
}

function slots(log) {
  const out = [];
  log.topics.slice(1).forEach((t, i) => { const a = asAddr(t); if (a) out.push({ slot: `topic${i + 1}`, addr: a }); });
  const data = log.data.slice(2);
  for (let i = 0; i * 64 < data.length; i++) { const a = asAddr("0x" + data.slice(i * 64, i * 64 + 64)); if (a) out.push({ slot: `data${i}`, addr: a }); }
  return out;
}

const head = parseInt(await rpc("eth_blockNumber", []), 16);
const QUOTES = new Set(["0x0bd7473cbbf81d9dd936c61117ed230d95006ca2"]); // filled loosely; quote tokens are ranked below anyway
for (const f of cfg.factories) {
  const logs = await firstLogs(f, head);
  if (!logs.length) { console.log(f.id, "NO LOGS"); continue; }
  const votes = { token: {}, creator: {} };
  for (const log of logs) {
    const tx = await rpc("eth_getTransactionByHash", [log.transactionHash]);
    for (const { slot, addr } of slots(log)) {
      const code = await rpc("eth_getCode", [addr, "latest"]);
      if (code === "0x") { if (addr === tx.from.toLowerCase()) votes.creator[slot] = (votes.creator[slot] || 0) + 1; continue; }
      const sym = decodeString(await rpc("eth_call", [{ to: addr, data: "0x95d89b41" }, "latest"]).catch(() => null));
      if (sym && !QUOTES.has(addr)) {
        // the new token is one whose first Transfer/creation is in this tx: check that its code did not exist one block earlier is not possible (no archive),
        // so prefer a slot whose address differs across the sample logs (quote tokens repeat).
        votes.token[slot] = votes.token[slot] || { n: 0, addrs: new Set(), sym: [] };
        votes.token[slot].n++; votes.token[slot].addrs.add(addr); votes.token[slot].sym.push(sym);
      }
    }
  }
  const tokenSlot = Object.entries(votes.token).sort((a, b) => b[1].addrs.size - a[1].addrs.size || b[1].n - a[1].n)[0];
  const creatorSlot = Object.entries(votes.creator).sort((a, b) => b[1] - a[1])[0];
  f.token = tokenSlot?.[0] || null;
  f.creator = creatorSlot?.[0] || "tx.from";
  console.log(f.id.padEnd(18), "token:", f.token, tokenSlot ? `[${tokenSlot[1].sym.join(",")}] distinct=${tokenSlot[1].addrs.size}` : "", "creator:", f.creator,
    "| all token slots:", Object.entries(votes.token).map(([s, v]) => `${s}(${v.addrs.size})`).join(" "));
}
if (process.argv.includes("--write")) { writeFileSync(FILE, JSON.stringify(cfg, null, 2) + "\n"); console.log("written"); }
