import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -32000;      -- 32 MB page cache: keeps memory flat on small machines
    PRAGMA temp_store = FILE;
    PRAGMA mmap_size = 0;

    -- every token we have seen launched (or registered as a base/stock token)
    CREATE TABLE IF NOT EXISTS tokens (
      address    TEXT PRIMARY KEY,           -- lowercase 0x…
      symbol     TEXT,                       -- raw symbol() as returned (NULL until metadata is read)
      name       TEXT,
      decimals   INTEGER,
      key        TEXT,                       -- tickerKey(symbol)
      skel       TEXT,                       -- skeleton(symbol)
      mixed      INTEGER DEFAULT 0,          -- mixed-script symbol (spoof signal)
      launchpad  TEXT,                       -- factory id, or 'registry'
      creator    TEXT,                       -- creator from the launch event (NULL when it must come from tx.from)
      block      INTEGER,
      tx         TEXT,
      ts         INTEGER,                    -- unix seconds (interpolated)
      meta       INTEGER DEFAULT 0           -- 0 = metadata pending, 1 = read, 2 = failed (not an ERC-20)
    );
    CREATE INDEX IF NOT EXISTS tokens_key  ON tokens(key);
    CREATE INDEX IF NOT EXISTS tokens_skel ON tokens(skel);
    CREATE INDEX IF NOT EXISTS tokens_block ON tokens(block DESC);
    CREATE INDEX IF NOT EXISTS tokens_ts ON tokens(ts);
    CREATE INDEX IF NOT EXISTS tokens_meta ON tokens(meta) WHERE meta = 0;
    CREATE INDEX IF NOT EXISTS tokens_pad ON tokens(launchpad);
    CREATE INDEX IF NOT EXISTS tokens_meta_all ON tokens(meta);
    CREATE INDEX IF NOT EXISTS tokens_ts_key ON tokens(ts, key, meta);
    -- first launch of a ticker in one seek (MIN(block) per key), instead of visiting every row with that key
    CREATE INDEX IF NOT EXISTS tokens_key_block ON tokens(key, block, meta);

    -- the one official contract per skeleton
    CREATE TABLE IF NOT EXISTS official (
      address  TEXT PRIMARY KEY,
      skel     TEXT NOT NULL,
      key      TEXT NOT NULL,
      tier     INTEGER NOT NULL,             -- 0 = issuer registry / chain base asset, 1 = creator-proven claim
      source   TEXT NOT NULL,                -- 'robinhood-registry' | 'chain-docs' | 'claim:<id>'
      x_handle TEXT,
      website  TEXT,
      logo     TEXT,
      since    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS official_skel ON official(skel);

    CREATE TABLE IF NOT EXISTS claims (
      id        TEXT PRIMARY KEY,
      token     TEXT NOT NULL,
      signer    TEXT,
      role      TEXT,                        -- how the signer proved authority: creator | owner
      x_handle  TEXT,
      website   TEXT,
      code      TEXT NOT NULL,               -- short code the project posts next to the CA
      issued    INTEGER NOT NULL,
      expiry    INTEGER NOT NULL,
      signature TEXT,
      x_ok      INTEGER DEFAULT 0,
      x_url     TEXT,
      web_ok    INTEGER DEFAULT 0,
      status    TEXT NOT NULL,               -- started | signed | pending | official | contested | rejected | revoked
      effective INTEGER,                   -- pending: when it becomes official (ms)
      fails     INTEGER DEFAULT 0,         -- consecutive failed proof re-checks
      reason    TEXT,
      created   INTEGER NOT NULL,
      updated   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claims_token ON claims(token);

    -- public, append-only change log (what changed on the list, and why)
    CREATE TABLE IF NOT EXISTS changelog (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      ts      INTEGER NOT NULL,
      action  TEXT NOT NULL,                 -- add | remove | contest
      address TEXT NOT NULL,
      symbol  TEXT,
      detail  TEXT
    );

    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  // migrations for databases created before a column existed
  const cols = new Set(db.prepare("PRAGMA table_info(claims)").all().map((c) => c.name));
  if (!cols.has("effective")) db.exec("ALTER TABLE claims ADD COLUMN effective INTEGER");
  if (!cols.has("fails")) db.exec("ALTER TABLE claims ADD COLUMN fails INTEGER DEFAULT 0");
  db.exec("CREATE INDEX IF NOT EXISTS tokens_creator ON tokens(creator) WHERE creator IS NOT NULL");
  // launch-tx sender, for launchpads whose launch event names no creator (filled by the deployer module)
  const tcols = new Set(db.prepare("PRAGMA table_info(tokens)").all().map((c) => c.name));
  if (!tcols.has("sender")) db.exec("ALTER TABLE tokens ADD COLUMN sender TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS tokens_sender ON tokens(sender) WHERE sender IS NOT NULL");
  // planner statistics: without them SQLite picks the near-useless meta index and scans 2M rows
  db.exec("PRAGMA analysis_limit = 2000; PRAGMA optimize = 0x10002;");
  return db;
}

export function tx(db, fn) {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}

export function getMeta(db, k, dflt = null) {
  const r = db.prepare("SELECT v FROM meta WHERE k = ?").get(k);
  return r ? r.v : dflt;
}
export function setMeta(db, k, v) {
  db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, String(v));
}
