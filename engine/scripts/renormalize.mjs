// Recomputes key, skel and mixed for tokens whose symbol has non-ASCII characters, after normalize.mjs changes.
// Safe to run while the engine runs (small transactions). Usage: node scripts/renormalize.mjs [db path]
import { DatabaseSync } from "node:sqlite";
import { tickerKey, skeleton, mixedScript } from "../src/normalize.mjs";

const db = new DatabaseSync(process.argv[2] || new URL("../data/pinnedca.db", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
db.exec("PRAGMA busy_timeout = 10000");
const rows = db.prepare("SELECT address, symbol, key, skel, mixed FROM tokens WHERE meta = 1 AND symbol GLOB '*[^ -~]*'").all();
const up = db.prepare("UPDATE tokens SET key = ?, skel = ?, mixed = ? WHERE address = ?");
let changed = 0;
for (let i = 0; i < rows.length; i += 500) {
  db.exec("BEGIN");
  for (const r of rows.slice(i, i + 500)) {
    const k = tickerKey(r.symbol), s = skeleton(r.symbol), m = mixedScript(r.symbol) ? 1 : 0;
    if (k !== r.key || s !== r.skel || m !== r.mixed) { up.run(k, s, m, r.address); changed++; }
  }
  db.exec("COMMIT");
}
console.log(`${rows.length} non-ASCII symbols checked, ${changed} updated`);
