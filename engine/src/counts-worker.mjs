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
  perPad: Object.fromEntries(db.prepare("SELECT launchpad, COUNT(*) n FROM tokens GROUP BY launchpad").all().map((r) => [r.launchpad, r.n])),
};
db.close();
parentPort.postMessage(out);
