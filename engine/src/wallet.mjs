// Wallet check: which tokens in a wallet are the official contract, and which only copy an official ticker.
// The public RPC caps address-less eth_getLogs at 30,000 blocks, so a wallet's full history cannot be read.
// Instead we ask balanceOf(wallet) on every contract that matters: all official contracts, every contract that
// copies an official ticker (same ticker or lookalike), and every launch of the last 7 days. Batches go through Multicall3.
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { MULTICALL3 } from "./config.mjs";

const MC = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);
const ADDR = /^0x[0-9a-f]{40}$/;
const BATCH = 800;

export function makeWallet({ db, rpc, labels }) {
  // the scope is rebuilt every 10 minutes; it is the same for every wallet
  let scope = null, scopeAt = 0;
  function getScope() {
    if (scope && Date.now() - scopeAt < 600_000) return scope;
    const since = Math.floor(Date.now() / 1000) - 7 * 86400;
    const rows = db.prepare(`
      SELECT address, decimals FROM tokens WHERE address IN (SELECT address FROM official)
      UNION SELECT t.address, t.decimals FROM tokens t INDEXED BY tokens_skel WHERE t.skel IN (SELECT skel FROM official) AND t.meta = 1
      UNION SELECT address, decimals FROM tokens INDEXED BY tokens_ts WHERE ts >= ? AND meta = 1`).all(since);
    scope = rows; scopeAt = Date.now();
    return scope;
  }

  async function balances(wallet, rows) {
    const data = "0x70a08231" + wallet.slice(2).padStart(64, "0");
    const out = [];
    for (let i = 0; i < rows.length; i += BATCH) {
      const part = rows.slice(i, i + BATCH);
      const calls = part.map((r) => ({ target: r.address, allowFailure: true, callData: data }));
      const raw = await rpc.call("eth_call", [{ to: MULTICALL3, data: encodeFunctionData({ abi: MC, functionName: "aggregate3", args: [calls] }), gas: "0x5f5e100" }, "latest"]);
      const res = decodeFunctionResult({ abi: MC, functionName: "aggregate3", data: raw });
      res.forEach((r, j) => {
        if (!r.success || r.returnData.length < 66) return;
        const v = BigInt(r.returnData.slice(0, 66));
        if (v > 0n) out.push({ ...part[j], raw: v });
      });
    }
    return out;
  }

  const memo = new Map();
  async function check(wallet) {
    const w = String(wallet || "").toLowerCase();
    if (!ADDR.test(w)) throw Object.assign(new Error("paste a wallet address (0x…)"), { status: 400 });
    const hit = memo.get(w);
    if (hit && Date.now() - hit.at < 120_000) return hit.v;
    const rows = getScope();
    const held = await balances(w, rows);
    const items = held.map((h) => {
      const l = labels.forToken(h.address);
      const d = h.decimals ?? 18;
      const whole = h.raw / 10n ** BigInt(d);
      const frac = Number(h.raw % 10n ** BigInt(d)) / 10 ** d;
      return { ...l, balance: Number(whole) + frac };
    });
    const rank = { same_ticker: 0, lookalike: 1, unverified: 2, official: 3, unknown: 4 };
    items.sort((a, b) => rank[a.label] - rank[b.label] || (a.symbol || "").localeCompare(b.symbol || ""));
    const v = {
      wallet: w, checked: rows.length, at: Date.now(),
      summary: {
        official: items.filter((i) => i.label === "official").length,
        copies: items.filter((i) => i.label === "same_ticker" || i.label === "lookalike").length,
        unverified: items.filter((i) => i.label === "unverified").length,
      },
      items,
      scope: "Checked every official contract, every contract that copies an official ticker, and every launch of the last 7 days.",
    };
    if (memo.size > 500) memo.clear();
    memo.set(w, { at: Date.now(), v });
    return v;
  }

  return { check };
}
