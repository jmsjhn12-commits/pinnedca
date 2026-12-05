# pinnedca

**Which contract is the official one?** Check a ticker or a contract address against the [PinnedCA](https://github.com/jmsjhn12-commits/pinnedca) registry for tokens on Robinhood Chain (chain id 4663).

Copies launch within minutes of a real token, with the same ticker, the same logo and an address that starts and ends like the real one. PinnedCA keeps one proven contract per ticker and labels every other contract that uses it.

Independent project. Not affiliated with Robinhood Markets, Inc. Labels describe contracts, not people, and are not investment advice: "official" means proven to be the project's contract, not safe to buy.

## CLI

```sh
npx pinnedca TSLA                  # the official contract for a ticker
npx pinnedca 0x<40 hex>            # is this contract the official one?
npx pinnedca "0x322f…3b2d"         # shortened addresses are flagged, never guessed
npx pinnedca "https://dexscreener.com/robinhood/0x…"   # any text containing an address
```

Exit codes: `0` official · `3` not official (copy or lookalike) · `4` unverified / no official · `2` incomplete address · `1` error. Add `--json` for the raw answer.

## Library

```js
import { check, resolve, isOfficial, createClient } from "pinnedca";

const r = await check("0x322f0929c4625ed5bad873c95208d54e1c003b2d");
r.label;            // "official" | "same_ticker" | "lookalike" | "unverified" | "pending" | "unknown"
r.official?.address // the real contract when this one isn't it

await isOfficial("0x…");          // true only for the proven contract
await resolve("WARREN");          // { official, sameTicker, others: [...] }

// your own server, a timeout, or a custom fetch
const client = createClient({ baseUrl: "https://your-pinnedca", timeoutMs: 5000 });
```

No dependencies. Works in Node 18+, Bun, Deno and browsers. Set `PINNEDCA_API` to point the default client at another server.

## Labels

| Label | Meaning |
|---|---|
| `official` | Listed by the asset issuer, or claimed by the token's creator wallet, confirmed on the project's X or website, after a 24-hour public waiting period |
| `same_ticker` | Same ticker as an official contract, different contract |
| `lookalike` | Ticker imitates an official one (other-alphabet letters, `2` / `NEW` / `OFFICIAL` suffixes, hidden right-to-left characters) |
| `unverified` | Nobody has proven which contract with this ticker is real |
| `stockTickerOnly: true` | Shares an issuer stock token's ticker but has a different name: a separate token, not an imitation of the stock |

## License

MIT
