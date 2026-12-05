// Reads symbol/name/decimals for pending tokens through Multicall3, many tokens per eth_call.
import { encodeFunctionData, decodeFunctionResult, hexToString, parseAbi } from "viem";
import { MULTICALL3, config } from "./config.mjs";
import { tickerKey, skeleton, mixedScript } from "./normalize.mjs";
import { tx } from "./db.mjs";

const MC = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);
const SEL = { symbol: "0x95d89b41", name: "0x06fdde03", decimals: "0x313ce567" };

// ERC-20 strings come back either ABI-encoded (string) or as a bytes32 (old tokens like MKR).
export function decodeText(ret) {
  if (!ret || ret === "0x") return null;
  const b = ret.slice(2);
  try {
    if (b.length >= 128) {
      const off = parseInt(b.slice(0, 64), 16);
      const len = parseInt(b.slice(off * 2, off * 2 + 64), 16);
      if (off === 32 && len <= 1000 && b.length >= 128 + len * 2) {
        return Buffer.from(b.slice(128, 128 + len * 2), "hex").toString("utf8").replace(/\0+$/, "");
      }
    }
    if (b.length === 64) return hexToString("0x" + b, { size: 32 }).replace(/\0+$/, "");
  } catch { /* fall through */ }
  return null;
}

export function decodeDecimals(ret) {
  if (!ret || ret.length < 66) return null;
  const n = parseInt(ret.slice(2, 66), 16);
  return Number.isFinite(n) && n <= 255 ? n : null;
}

const clean = (s, max) => (s == null ? null : s.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max));

export function makeMetadata(ctx, { batch = config.metaBatch } = {}) {
  const { db, rpc } = ctx;
  const pending = db.prepare("SELECT address FROM tokens WHERE meta = 0 ORDER BY block DESC LIMIT ?");
  const ok = db.prepare("UPDATE tokens SET symbol = ?, name = ?, decimals = ?, key = ?, skel = ?, mixed = ?, meta = 1 WHERE address = ?");
  const bad = db.prepare("UPDATE tokens SET meta = 2 WHERE address = ?");

  async function readMany(addresses) {
    const calls = addresses.flatMap((a) => [SEL.symbol, SEL.name, SEL.decimals].map((d) => ({ target: a, allowFailure: true, callData: d })));
    const data = encodeFunctionData({ abi: MC, functionName: "aggregate3", args: [calls] });
    const raw = await rpc.call("eth_call", [{ to: MULTICALL3, data }, "latest"]);
    const res = decodeFunctionResult({ abi: MC, functionName: "aggregate3", data: raw });
    return addresses.map((address, i) => {
      const [s, n, d] = res.slice(i * 3, i * 3 + 3);
      return {
        address,
        symbol: s.success ? clean(decodeText(s.returnData), 64) : null,
        name: n.success ? clean(decodeText(n.returnData), 128) : null,
        decimals: d.success ? decodeDecimals(d.returnData) : null,
      };
    });
  }

  // newest first, so fresh launches get labels before the long backfill tail
  async function step() {
    const rows = pending.all(batch).map((r) => r.address);
    if (!rows.length) return 0;
    let out;
    // Only a revert says something about the tokens. A network error, a 429 or a timeout says nothing:
    // rethrow it so the rows stay pending (meta = 0) and the loop retries after a pause.
    const reverted = (e) => /revert|out of gas|execution|invalid opcode/i.test(String(e?.message || e));
    const orBad = (part) => readMany(part).catch((e) => { if (!reverted(e)) throw e; return part.map((address) => ({ address })); });
    try { out = await readMany(rows); } catch (e) {
      if (!reverted(e)) throw e;
      // one broken token can make the whole aggregate revert (out-of-gas): retry halves
      if (rows.length === 1) { bad.run(rows[0]); return 1; }
      const half = Math.ceil(rows.length / 2);
      out = [...(await orBad(rows.slice(0, half))), ...(await orBad(rows.slice(half)))];
    }
    tx(db, () => {
      for (const t of out) {
        if (t.symbol == null || t.symbol === "") { bad.run(t.address); continue; }
        ok.run(t.symbol, t.name, t.decimals, tickerKey(t.symbol), skeleton(t.symbol), mixedScript(t.symbol) ? 1 : 0, t.address);
      }
    });
    return out.length;
  }

  return { step, readMany };
}
