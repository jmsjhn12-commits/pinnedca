// Whole-table counts, on their own thread with their own read-only connection: on a busy shared disk they take
// minutes, and node:sqlite blocks whichever thread runs them. The API keeps answering with the last numbers.
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(workerData.dbPath, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000; PRAGMA cache_size = -16000;");
const n = (sql) => db.prepare(sql).get().n;
const rowid = Number(db.prepare("SELECT MAX(rowid) r FROM tokens").get().r || 0);
const out = {
  at: Date.now(),
  rowid,
  tokens: n("SELECT COUNT(*) n FROM tokens WHERE launchpad <> 'registry'"),
  labelled: n("SELECT COUNT(*) n FROM tokens WHERE meta = 1"),
  metadataPending: n("SELECT COUNT(*) n FROM tokens WHERE meta = 0"),
  // what one wallet scan reads besides the officials: every other contract on an official ticker, and the last 7 days
  copies: Number(db.prepare("SELECT SUM((SELECT COUNT(*) FROM tokens INDEXED BY tokens_key WHERE key = o.key) - 1) n FROM official o WHERE o.key <> ''").get().n || 0),
  launches7d: Number(db.prepare("SELECT COUNT(*) n FROM tokens INDEXED BY tokens_ts WHERE ts >= ? AND launchpad <> 'registry'").get(Math.floor(Date.now() / 1000) - 7 * 86400).n || 0),
  perPad: Object.fromEntries(db.prepare("SELECT launchpad, COUNT(*) n FROM tokens GROUP BY launchpad").all().map((r) => [r.launchpad, r.n])),
};
db.close();
parentPort.postMessage(out);
