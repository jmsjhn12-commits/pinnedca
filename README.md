<p align="center"><img src="web/og.png" alt="PinnedCA: one ticker, one real contract" width="100%"></p>

<p align="center"><img src="web/icon-256.png" alt="PinnedCA logo" width="72"></p>

# PinnedCA

<p align="center"><a href="https://pinnedca.xyz">pinnedca.xyz</a></p>

Which contract is the real one? PinnedCA keeps **one official contract per ticker** for tokens deployed on Robinhood Chain (chain id 4663) and labels every other contract that copies the ticker.

Independent project. Not affiliated with Robinhood Markets, Inc.

## How a contract becomes official

| Tier | Proof | Source |
|---|---|---|
| 0 | Listed by the issuer itself | the issuer's public stock-token registry, chain base assets (WETH, USDG) |
| 1 | **Both** a signature from the wallet that created the token (launch event / launch tx) or its `owner()`, **and** a public post: the project's X account posts the CA + a one-time code, or its website serves `/.well-known/pinnedca.json` | claim flow on the site |

Being first to deploy is never proof: copycats deploy decoys before the real CA is announced. A second fully-proven claim on a ticker that already has an official contract is marked **contested** and goes to review. Tickers owned by an issuer-registered asset can't be claimed by anyone else.

## Labels

Labels describe contracts with facts, never people:

- `official`: the proven contract for its ticker
- `same_ticker`: same ticker as an official contract, but a different contract
- `lookalike`: ticker imitates an official one (homoglyphs like Cyrillic `Р`, suffixes like `2`, `NEW`, `OFFICIAL`)
- `unverified`: nobody has proven an official contract for this ticker yet

Every addition and removal is written to a public change log with its reason.

## Engine

```
launch contracts (30, config/factories.json) ──► ingest (backfill + live tail) ──► tokens
issuer registry (hourly) ───────────────────────────────────────────────────────► official (tier 0)
Multicall3 symbol/name/decimals ─► normalise (key, skeleton, mixed-script) ─────► tokens
claims (EIP-712 + X oEmbed / .well-known) ──────────────────────────────────────► official (tier 1)
labels ──► API · tokenlist.json (Uniswap format) · badge · embed · RSS
```

- `engine/config/factories.json`: every launchpad contract on the chain with its launch event (`topic0`) and where the token and creator sit in the log. Filter is always `(address, topic0)` because several launchpads share an event signature. `scripts/discover-slots.mjs` re-derives the slots from real logs.
- Node ≥ 22.13 (built-in `node:sqlite`), one dependency (`viem`).

```
cd engine
npm install
npm start          # API + web on http://127.0.0.1:8790
npm test
```

Environment: `PORT`, `HOST`, `RPC_URL`, `RPC_MIN_GAP_MS` (public RPC rate-limits at ~4 req/s), `DB_PATH`, `WEB_DIR`, `SITE_URL`, `PRODUCT_NAME`, `ADMIN_TOKEN`, `TRUST_PROXY=1` (behind nginx), `BACKFILL=0`.

## API

| | |
|---|---|
| `GET /api/check/0x…` | label for a contract, and the official contract for its ticker |
| `GET /api/resolve?symbol=TSLA` | official contract for a ticker + other contracts using it |
| `GET /api/search?q=` | ticker or address |
| `GET /api/recent?limit=` | newest launches, labelled |
| `GET /api/collisions?hours=24` | most copied tickers |
| `GET /api/changelog` | every list change and why |
| `GET /api/stats` | index size, backfill progress, live head |
| `GET /api/market/0x…[?lite=1]` | measured on-chain: pools, real liquidity (USD), price, market cap, 24h trades/volume, holders, top-10 and creator share, a simulated transfer test (eth_call, nothing sent), self-declared socials from the launch data. Cached 10 min; `lite` = pools, liquidity and 24h only |
| `GET /tokenlist.json` | official contracts in Uniswap Token List format |
| `GET /badge/0x….svg` | embeddable badge |
| `POST /api/claims` → `/sign` → `/x` or `/website` | claim flow |
| `POST /api/admin/claims/:id/decide`, `/api/admin/revoke` | reviewer actions (`x-admin-token`) |

## Website proof file

`https://<your-site>/.well-known/pinnedca.json`

```json
{ "chainId": 4663, "tokens": ["0xYourTokenAddress"] }
```

Labels are information only, not investment advice.

## Running locally

`scripts/supervise.mjs` restarts the engine if it exits and writes each exit to `data/supervisor.log`; on a VPS use systemd or pm2 instead.

Token logos: `/api/logo/0x…` reads the logo from the token contract (`logo()`, `tokenURI()`, `metaURI()`, … per launchpad), then the launch calldata, then Trust Wallet and DexScreener; every image is re-encoded to a 128px webp (sharp) and cached in `data/logos/`. Set `IPFS_GATEWAYS` to override the gateway list (default filebase, 4everland, pinata).

The engine keeps memory flat (32 MB SQLite cache, 384 MB heap cap). On Windows, run it as a detached process so a terminal or tool session closing does not stop it:

```powershell
cd engine
Start-Process node -ArgumentList 'scripts/supervise.mjs' -WindowStyle Hidden -RedirectStandardOutput data\engine.out.log -RedirectStandardError data\engine.err.log
```

A backup of the database is written once a day to `engine/data/backup/` (the two newest are kept).

## Features added in v3 (2026-12-05)

| Feature | Endpoint / command | How it works |
|---|---|---|
| Wallet check ("do I hold a copy?") | `GET /api/wallet/0x…` · `/?wallet=0x…` | balanceOf on every official contract, every contract copying an official ticker, and every 7-day launch (~36k) via Multicall3; ~30 s, 6/min per IP |
| Launcher history | `GET /api/deployer/0x…` (`?by=token` for a token's launcher) · `/?dev=0x…` | launches, 24h launches, % that reused an existing ticker, account kind (wallet / EIP-7702 / contract); tx senders back-filled for launchpads whose event has no creator |
| Contract checks | `GET /api/contract/0x…` | masked-bytecode fingerprint vs the launchpad's usual template, EIP-1967 proxy slot, clone pattern, owner(); second opinion from GoPlus (tax, honeypot, mint, blacklist, top-10 holders) |
| Address lookalike | `addressLookalike` in `/api/check` | same first 4 / last 4 hex as an official contract |
| Alerts | `GET /feed/TICKER.rss` · browser watchlist | every new contract on a ticker; label changes on starred contracts |
| Leaderboard | `GET /api/leaderboard?hours=24|168` | top launching addresses, launchpad reuse rate, most-copied official tickers |
| Embed | `/embed/0x…` (iframe) | live card with ticker, CA, copy button and label |

On a VPS, point `RPC_URL` at a private RPC: the public node rate-limits around 4 req/s, so background jobs here run slowly on purpose.

## npm package

`sdk/` is published as [`pinnedca`](https://www.npmjs.com/package/pinnedca): `npx pinnedca TSLA`, or `import { check } from "pinnedca"`. See `sdk/README.md`.

## License

MIT
