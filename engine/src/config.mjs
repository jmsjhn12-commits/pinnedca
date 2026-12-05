import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const env = process.env;
const root = new URL("../", import.meta.url);

export const CHAIN_ID = 4663;

export const config = {
  port: Number(env.PORT || 8790),
  host: env.HOST || "127.0.0.1",
  rpcUrl: env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com",
  rpcMinGapMs: Number(env.RPC_MIN_GAP_MS || 350), // public RPC answers 429 above ~4 req/s
  rpcGlobalGapMs: Number(env.RPC_GLOBAL_GAP_MS ?? 230), // all clients together: ~4.3 req/s; 0 with a private RPC
  dbPath: env.DB_PATH || fileURLToPath(new URL("data/pinnedca.db", root)),
  webDir: env.WEB_DIR || fileURLToPath(new URL("../web/", root)),
  rhApi: env.RH_API || "https://api.robinhood.com/rhj",
  pollMs: Number(env.POLL_MS || 4000),
  backfill: env.BACKFILL !== "0",
  metaBatch: Number(env.META_BATCH || 500),
  siteUrl: (env.SITE_URL || "http://127.0.0.1:8790").replace(/\/$/, ""),
  productName: env.PRODUCT_NAME || "PinnedCA",
  adminToken: env.ADMIN_TOKEN || "",
  trustProxy: env.TRUST_PROXY === "1",
  trustCloudflare: env.TRUST_CLOUDFLARE === "1", // only when the origin accepts traffic from Cloudflare alone
  claimTtlSec: 30 * 60,
  // a proven claim waits in public before it becomes official, so a hacked account or an impostor can be disputed
  pendingSec: Number(process.env.PENDING_SEC ?? 24 * 3600),
  // an address that "created" more tokens than this is a shared launcher/relayer, not a project wallet
  relayerThreshold: Number(process.env.RELAYER_THRESHOLD ?? 50),
  recheckMs: Number(process.env.RECHECK_MS ?? 6 * 3600_000),
};

export const factories = JSON.parse(readFileSync(new URL("config/factories.json", root), "utf8")).factories.map((f) => ({
  ...f, address: f.address.toLowerCase(), topic0: f.topic0.toLowerCase(),
}));

// Base assets every list on this chain needs. Addresses checked on-chain / Robinhood + Uniswap docs, 2026-12-04.
export const BASE_TOKENS = [
  { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", symbol: "WETH", name: "Wrapped Ether", decimals: 18, source: "chain-docs" },
  { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", symbol: "USDG", name: "Global Dollar", decimals: 6, source: "chain-docs",
    logo: "https://coin-images.coingecko.com/coins/images/51281/large/GDN_USDG_Token_200x200.png?1730484111" },
];

export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
