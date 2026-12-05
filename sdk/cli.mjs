#!/usr/bin/env node
// npx pinnedca <ticker | 0x address | link>  ·  is this the official contract?
import { createClient } from "./index.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const apiArg = args.find((a) => a.startsWith("--api="));
const q = args.filter((a) => !a.startsWith("--")).join(" ").trim();

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const green = c(32), magenta = c(35), yellow = c(33), dim = c(2), bold = c(1);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

if (!q || args.includes("-h") || args.includes("--help")) {
  console.log(`pinnedca: which contract is the official one? (Robinhood Chain)

  npx pinnedca TSLA                 official contract for a ticker
  npx pinnedca 0x322f…3b2d          shortened addresses are flagged
  npx pinnedca 0x<40 hex>           label one contract
  npx pinnedca <link or post text>  the address inside it is checked

  --json        raw API answer
  --api=URL     another PinnedCA server (or set PINNEDCA_API)`);
  process.exitCode = q ? 0 : 1;
} else {

const client = createClient({ baseUrl: apiArg?.slice(6) });
async function main() {
try {
  const r = await client.search(q);
  if (json) { console.log(JSON.stringify(r, null, 2)); return void (process.exitCode = 0); }
  const site = `${client.baseUrl}/?q=${encodeURIComponent(q)}`;
  if (r.type === "partial") {
    console.log(yellow(bold("! INCOMPLETE ADDRESS")) + "  copies are made to match the first and last characters. Paste the full 42-character address.");
    for (const t of r.result) console.log(`  ${t.label === "official" ? green("✓ official") : t.label === "same_ticker" || t.label === "lookalike" ? magenta("✕ not official") : dim("· " + t.label)}  $${t.symbol}  ${t.address}`);
    return void (process.exitCode = 2);
  }
  if (r.type === "address") {
    const t = r.result;
    const bad = t.label === "same_ticker" || t.label === "lookalike";
    if (t.label === "official") console.log(green(bold(`✓ OFFICIAL $${t.symbol}`)) + `  ${t.address}`);
    else if (bad && t.stockTickerOnly) console.log(yellow(bold(`! OTHER TOKEN`)) + `  $${t.symbol} shares the ${t.official.name} stock token's ticker but is a different token. No official memecoin $${t.symbol} is proven.`);
    else if (bad) console.log(magenta(bold(`✕ NOT OFFICIAL`)) + `  this is not the official $${t.official.symbol}.\n  Official: ${green(t.official.address)}`);
    else if (t.label === "unverified") console.log(bold(`· UNVERIFIED $${t.symbol}`) + `  nobody has proven which $${t.symbol} is real${t.sameTicker ? ` (${t.sameTicker} other contracts use it)` : ""}.`);
    else console.log(dim(`· ${t.label.toUpperCase()}`) + `  ${short(t.address)} ${t.text || ""}`);
    console.log(dim(`  ${site}`));
    return void (process.exitCode = t.label === "official" ? 0 : bad ? 3 : 4);
  }
  const s = r.result;
  if (s.official) console.log(green(bold(`✓ OFFICIAL $${s.official.symbol}`)) + `  ${s.official.address}${s.sameTicker ? dim(`  · ${s.sameTicker} other contracts use this ticker`) : ""}`);
  else if (s.officialForSimilarTicker) console.log(magenta(bold(`✕ LOOKALIKE`)) + `  $${s.key} reads like $${s.officialForSimilarTicker.symbol}. Official: ${green(s.officialForSimilarTicker.address)}`);
  else console.log(bold(`· NO OFFICIAL $${s.key} YET`) + `  ${s.sameTicker ? `${s.sameTicker} contracts use it; get the CA from the project's own X or website.` : "no contract with this ticker is indexed."}`);
  console.log(dim(`  ${site}`));
  return void (process.exitCode = s.official ? 0 : 4);
} catch (e) {
  console.error(magenta(`pinnedca: ${e.message}`));
  return void (process.exitCode = 1);
}
}
await main();
}
