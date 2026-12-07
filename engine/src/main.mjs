import { createPublicClient, http, defineChain } from "viem";
import { config, CHAIN_ID } from "./config.mjs";
import { openDb } from "./db.mjs";
import { makeRpc } from "./rpc.mjs";
import { makeIngestor } from "./ingest.mjs";
import { makeMetadata, decodeText } from "./metadata.mjs";
import { syncTier0 } from "./registry.mjs";
import { makeLabels } from "./labels.mjs";
import { makeClaims } from "./claims.mjs";
import { makeApi } from "./api.mjs";
import { makeMarket } from "./market.mjs";
import { makeLogos } from "./logos.mjs";
import { backup } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { makeDeployers } from "./deployer.mjs";
import { makeWallet } from "./wallet.mjs";
import { makeAlerts } from "./alerts.mjs";
import { makeLeaderboard } from "./leaderboard.mjs";
import { makeContracts } from "./contract.mjs";
import { makeLarp } from "./larp.mjs";

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const db = openDb(config.dbPath);
// separate queues so the live tail is never stuck behind a long backfill request
const rpcLive = makeRpc({ minGapMs: 500, priority: 0 });
const rpcBulk = makeRpc({ minGapMs: config.rpcMinGapMs, priority: 4 });
const rpcMeta = makeRpc({ minGapMs: 400, priority: 1 });
const rpcMarket = makeRpc({ minGapMs: 350 });

const chain = defineChain({ id: CHAIN_ID, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [config.rpcUrl] } } });
const viemClient = createPublicClient({ chain, transport: http(config.rpcUrl, { retryCount: 2, timeout: 20_000 }) });
// verifyTypedData on the client also accepts smart-wallet signatures (ERC-1271 / ERC-6492)
const verifier = (args) => viemClient.verifyTypedData(args);

const rpcAdhoc = makeRpc({ minGapMs: 600, priority: 2 }); // on-demand reads for addresses outside the index
const labels = makeLabels(db, { readToken: async (a) => {
  if ((await rpcAdhoc.call("eth_getCode", [a, "latest"])).length <= 2) return null;
  const [sym, nm] = await Promise.all([
    rpcAdhoc.call("eth_call", [{ to: a, data: "0x95d89b41" }, "latest"]).catch(() => null),
    rpcAdhoc.call("eth_call", [{ to: a, data: "0x06fdde03" }, "latest"]).catch(() => null)]);
  return { symbol: sym ? decodeText(sym) : null, name: nm ? decodeText(nm) : null };
} });
const claims = makeClaims({ db, rpc: rpcLive, verifier, log });
const live = makeIngestor({ db, rpc: rpcLive, log });
const bulk = makeIngestor({ db, rpc: rpcBulk, log });
const meta = makeMetadata({ db, rpc: rpcMeta });

const market = makeMarket({ db, rpc: rpcMarket, log });
const logos = makeLogos({ db, rpc: makeRpc({ minGapMs: 350 }), dir: new URL("../data/logos/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"), log, resolvers: [async (a) => { await market.socials(a); return null; }] });
const deployers = makeDeployers({ db, rpc: rpcAdhoc, labels }); // page requests never share the live tail's queue
const wallet = makeWallet({ db, rpc: makeRpc({ minGapMs: 150, priority: 3 }), labels });
const alerts = makeAlerts({ db, labels });
const leaderboard = makeLeaderboard({ db });
const contracts = makeContracts({ db, rpc: makeRpc({ minGapMs: 350 }), log });
const larp = makeLarp({ db, labels, logos, market, log });
const server = makeApi({ db, labels, claims, market, logos, deployers, wallet, alerts, leaderboard, contracts, larp });
server.requestTimeout = 120_000; server.headersTimeout = 20_000; server.keepAliveTimeout = 5_000;
server.on("error", (e) => { log("server error:", e.code || e.message); process.exit(1); });
server.on("clientError", (e, sock) => { try { sock.destroy(); } catch { /* gone */ } });
server.listen(config.port, config.host, () => log(`${config.productName} API on http://${config.host}:${config.port}`));

// never die silently: write the reason, then exit so the supervisor restarts us
process.on("unhandledRejection", (e) => { log("unhandledRejection:", e?.stack || e); });
process.on("uncaughtException", (e) => { log("uncaughtException:", e?.stack || e); process.exit(1); });
setInterval(() => {
  const m = process.memoryUsage();
  log(`mem: heap ${Math.round(m.heapUsed / 1e6)}/${Math.round(m.heapTotal / 1e6)}MB rss ${Math.round(m.rss / 1e6)}MB`);
}, 600_000).unref();

async function forever(name, fn, gapMs) {
  for (;;) {
    try { await fn(); } catch (e) { log(`${name} error:`, e.message); await sleep(Math.max(gapMs, 5000)); }
    await sleep(gapMs);
  }
}

// Tier 0 registry: at start and hourly
forever("registry", async () => { const r = await syncTier0({ db }); log(`registry: ${r.total} tier-0 (+${r.added} -${r.removed})`); await sleep(3600_000); }, 1000);

// claims: activate pending claims whose waiting period passed; re-check public proofs of official ones
forever("claims-settle", () => claims.settle(), 60_000);
forever("claims-recheck", () => claims.recheck(), config.recheckMs);

// live tail (fixes the backfill target first, so the tail and backfill never overlap)
await live.target();
forever("tail", async () => { const n = await live.tail(); if (n) log(`live: +${n} launches`); }, config.pollMs);

// logos: fetch the logo each new launch declares, newest first, so pages show real logos at once
const noLogoYet = db.prepare(`SELECT t.address FROM tokens t INDEXED BY tokens_block WHERE t.meta = 1 AND t.launchpad <> 'registry'
  AND NOT EXISTS (SELECT 1 FROM logos l WHERE l.address = t.address) ORDER BY t.block DESC LIMIT 12`);
forever("logos", async () => {
  const rows = noLogoYet.all();
  await Promise.all(rows.map((r) => logos.logo(r.address).catch(() => null)));
  if (rows.length) await sleep(1500);
}, 4000);

// launch-tx senders for launchpads whose event names no creator (deployer profiles need them)
// picture hashes for logos stored before hashing existed
forever("logohash", async () => { const n = await logos.hashPending(150); if (!n) await sleep(600_000); }, 2000);
forever("senders", async () => {
  try { const n = await deployers.fillSenders(config.rpcUrl); await sleep(n ? 5000 : 600_000); }
  catch (e) { if (e.status === 429) await sleep(30_000); else throw e; }
}, 500);

// metadata: newest first, keeps going while anything is pending
forever("metadata", async () => { while ((await meta.step()) > 0); }, 3000);

// daily online backup (page-stepped, so the API keeps answering); keeps the two newest copies
forever("backup", async () => {
  const dir = join(dirname(config.dbPath), "backup");
  mkdirSync(dir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const name = `pinnedca-${day}.db`;
  for (const f of readdirSync(dir).filter((f) => f.includes(".part"))) rmSync(join(dir, f), { force: true });
  await sleep(600_000); // let start-up work finish first
  if (!readdirSync(dir).includes(name)) {
    await backup(db, join(dir, name + ".part"), { rate: 200 });
    rmSync(join(dir, name), { force: true });
    (await import("node:fs")).renameSync(join(dir, name + ".part"), join(dir, name));
    log(`backup: ${name}`);
    for (const old of readdirSync(dir).filter((f) => /^pinnedca-.*\.db$/.test(f)).sort().slice(0, -2)) rmSync(join(dir, old), { force: true });
  }
  await sleep(3000_000);
}, 60_000);

// backfill: whole history once
if (config.backfill) {
  forever("backfill", async () => {
    const n = await bulk.backfillAll();
    log(`backfill complete: +${n} launches`);
    await new Promise(() => {}); // done; park this loop
  }, 10_000);
}

process.on("SIGINT", () => { server.close(); db.close(); process.exit(0); });
process.on("SIGTERM", () => { server.close(); db.close(); process.exit(0); });

// Warm the market cache for what buyers search after seeing it on X: the newest contracts of the most-copied tickers.
// One lite measurement at a time, only while no visitor is waiting, so it never slows a real lookup.
{
  const topKeys = db.prepare(`SELECT key, COUNT(*) n FROM tokens INDEXED BY tokens_ts_key WHERE ts >= ? AND meta = 1 AND key <> '' GROUP BY key HAVING n > 1 ORDER BY n DESC LIMIT 12`);
  const newestOf = db.prepare("SELECT address FROM tokens WHERE key = ? AND meta = 1 AND launchpad <> 'registry' ORDER BY block DESC LIMIT 8");
  forever("market warm-up", async () => {
    const keys = topKeys.all(Math.floor(Date.now() / 1000) - 86_400);
    for (const { key } of keys) for (const { address } of newestOf.all(key)) {
      if (market.fresh(address)) continue;
      while (!market.idle()) await sleep(5_000);
      await market.get(address, { lite: true }).catch(() => {});
      await sleep(4_000);
    }
  }, 15 * 60_000);
}

