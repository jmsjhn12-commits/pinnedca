// Keeps the engine running on a machine without systemd/pm2 (local Windows dev).
// Restarts it when it exits, with a growing pause if it keeps crashing, and logs each exit with its code.
// Usage: node scripts/supervise.mjs   (run from the engine folder)
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const LOG = "data/supervisor.log";
const note = (s) => appendFileSync(LOG, `${new Date().toISOString()} supervisor: ${s}\n`);
let fails = 0;

function start() {
  const t0 = Date.now();
  const child = spawn(process.execPath, ["--max-old-space-size=384", "--disable-warning=ExperimentalWarning", "src/main.mjs"], { stdio: ["ignore", "inherit", "inherit"] });
  child.on("exit", (code, sig) => {
    fails = Date.now() - t0 > 300_000 ? 0 : fails + 1;
    const wait = Math.min(60_000, 2000 * 2 ** fails);
    note(`engine exited (code ${code}, signal ${sig}); restarting in ${wait / 1000}s`);
    setTimeout(start, wait);
  });
  for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => { child.kill(s); process.exit(0); });
}
note("starting engine");
start();
