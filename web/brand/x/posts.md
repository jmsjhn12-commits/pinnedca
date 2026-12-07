# PinnedCA — X content kit (updated 7 Dec 2026)

Based on reports/Strategi promosi launch token PinnedCA.md. Rules for every post:
- Pre-launch: talk about the PRODUCT only. No token mention in posts or replies before the 23 Dec announcement
  (and only after the lawyer's answer + go/no-go, see report checklist).
- No cashtags for stock tickers ($NVDA → X shows the Nasdaq price chip). Write tickers plain: NVDA, AMC.
- Neutral labels: "same ticker as 0x…", "no official yet". Never "scam".
- Never: price targets, "100x", "buy now", paid raids/pods, paid callers, giveaways that require buying.
- Always "independent registry on Robinhood Chain, not affiliated with Robinhood" where the brand is named.
- Images: daily card = `bash trueca/web/brand/x/make-daily.sh` → x/daily-YYYY-MM-DD.png (live numbers).

## Profile fixes (done 7 Dec)
- Bio (154 chars): One ticker. One real contract. Paste a CA or $TICKER to see which one is official. Independent registry on Robinhood Chain, not affiliated with Robinhood.
- Banner: eyebrow now "Independent contract registry on Robinhood Chain" (x-banner-1500x500.png re-rendered).

## Weekly rhythm (pre-launch, from 9 Dec)
| Day | Post | Image |
|---|---|---|
| Every day | Daily data post (template A) | daily-*.png |
| Every day | 10–30 useful replies spread over the day (templates R1–R3) — no token talk | — |
| Mon (from 14 Dec) | "Copycat of the week" thread (template C) | screenshot of the ticker page |
| Wed | Creator claim CTA + thank-you tags for projects that pinned (template D) | — |
| Fri | Product update / changelog post (what shipped this week) | screenshot |

## A — Daily data post (ready for 7/8 Dec, live numbers)
Last 24h on Robinhood Chain:

1,091 new tokens. 931 of them (85%) reused a ticker that already existed.

Most copied today:
· AMC: 12 contracts, 1 official
· BLIP: 11 contracts, no official yet
· BITCOINER: 10 contracts, no official yet

Paste any CA or ticker → pinnedca.xyz

Image: daily-2026-12-07.png

## B — Trust post (pin-worthy, post once before any token talk)
PinnedCA will never DM you a contract address.

We never ask you to connect a wallet to "verify".
A CA is official here only when the deployer wallet signs it and the project posts it from its own X.

If someone DMs you "the real CA", it isn't.

## D — Creator claim CTA
Launching on Robinhood Chain?

Pin your official CA on PinnedCA, free:
1. sign one message with the wallet that deployed it (no gas, no approval)
2. post the CA from your project's X

After a short public window, every copy of your ticker shows "same ticker as 0x…".

pinnedca.xyz → Claim your token

## C — Copycat of the week (thread template, Mondays)
1/ Copycat of the week: {TICKER}
{N} contracts launched with this ticker in 7 days across {pads}. {official line: "1 is official: 0x…" / "none is official yet"}.
2/ How the copies were made: {same deployer? lookalike letters? same logo?} (screenshot from pinnedca.xyz/?q={TICKER})
3/ How to check any CA in 5 seconds: paste it at pinnedca.xyz (or pinnedca.xyz/?q={TICKER}).

## R — Reply templates (adapt, don't copy-paste in bulk)
R1 (someone asks "which CA is real?"): "Checked it on PinnedCA: {N} contracts use {TICKER}; {official line}. pinnedca.xyz/?q={TICKER}"
R2 (project posts its CA): "Want this pinned so copies get labelled? Free: sign with the deployer wallet → pinnedca.xyz"
R3 (copycat spotted): "Heads up: this one is a same-ticker copy (deployed {time} after the original). Original: 0x…"

## Token posts — DRAFTS ONLY, do not post before lawyer answer (22 Dec) + go/no-go (29 Dec)
T1 (23 Dec, announcement): PinnedCA token launches on Pons v3 in the first week of January.
The CA will appear in exactly two places: pinnedca.xyz (pinned as entry #1, signed by the deployer) and a pinned post on this account. We will not DM anyone. Dev wallet: 0x… (it will not fund other wallets before launch).
Not financial advice. Crypto is highly volatile; you can lose everything.
T2 (launch minute): CA: 0x…
Proof it's ours: pinnedca.xyz/?q=0x… (signed by deployer 0x…, same minute as deploy).
LP locked by Pons v3: {link} · dev opening buy: {x}% from 0x… {tx link}
Not financial advice. High risk.
T3 (hour 1): {N} tokens copied our ticker in the first hour. Here's how PinnedCA labels them. {screenshot}

## Posted
- 7 Dec: P1 https://x.com/pinnedca/status/2129855768769724457 (pinned; $NVDA shows as Nasdaq price chip), P2 https://x.com/pinnedca/status/2129856778682659011, P3 reply with og.png.
- New account = X "graduated access" (not in search/trends yet). Free accounts: 50 posts / 200 replies a day → Premium Basic (~$3/mo) recommended.
- 7 Dec (approved): bio + banner updated with 'independent / not affiliated' wording; site hero eyebrow changed (commit cd48ee6, deployed).
- 7 Dec: A daily post (1,092 / 932, 85%) with daily-2026-12-07.png — shortened to fit 280 ('reused an existing ticker'); B trust post 'PinnedCA will never DM you'.
- Note: X counts a link as 23 chars; free accounts cap at 280 chars.
- 7 Dec: npm package pinnedca UNPUBLISHED (all versions) to cut the link with the npm account that also owns tickbox. Don't mention npx/npm in posts. P3 (npx pinnedca TSLA) now points to a dead command.
- 7 Dec: P3 (npx pinnedca TSLA reply) deleted after the npm unpublish. Account now: P1 (pinned), P2, daily post A, trust post B = 4 posts.
