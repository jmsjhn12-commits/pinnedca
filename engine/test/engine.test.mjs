import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { verifyTypedData, getAddress } from "viem";
import { openDb } from "../src/db.mjs";
import { tickerKey, skeleton, mixedScript } from "../src/normalize.mjs";
import { readSlot, parseLaunch, makeIngestor } from "../src/ingest.mjs";
import { decodeText, decodeDecimals } from "../src/metadata.mjs";
import { parseAssets, applyTier0 } from "../src/registry.mjs";
import { makeLabels } from "../src/labels.mjs";
import { makeClaims, forVerify } from "../src/claims.mjs";
import { buildTokenList, listVersion, badgeSvg } from "../src/publish.mjs";
import { makeApi } from "../src/api.mjs";
import { tickerKey as tk } from "../src/normalize.mjs";

const A = (n) => "0x" + n.toString(16).padStart(40, "0");
const word = (addr) => "0x" + "0".repeat(24) + addr.slice(2);

function addToken(db, address, symbol, extra = {}) {
  db.prepare(`INSERT INTO tokens (address, symbol, name, decimals, key, skel, mixed, launchpad, creator, block, tx, ts, meta)
    VALUES (?, ?, ?, 18, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(address, symbol, extra.name || symbol, tickerKey(symbol), skeleton(symbol),
    mixedScript(symbol) ? 1 : 0, extra.launchpad || "pons-v3", extra.creator ?? null, extra.block || 1, extra.tx || "0xabc", extra.ts || 1);
}

test("ticker key and skeleton catch lookalikes", () => {
  assert.equal(tickerKey("  $pepe "), "PEPE");
  assert.equal(tickerKey("PE​PE"), "PEPE");
  assert.equal(skeleton("PEPE"), "PEPE");
  assert.equal(skeleton("PEPE2"), "PEPE");
  assert.equal(skeleton("PEPE1"), "PEPE");
  assert.equal(skeleton("pepe-new"), "PEPE");
  assert.equal(skeleton("OFFICIAL PEPE"), "PEPE");
  assert.equal(skeleton("ΡΕΡΕ"), "PEPE"); // Greek capitals
  assert.equal(skeleton("рерe"), "PEPE"); // Cyrillic + Latin
  assert.equal(skeleton("S0L"), "SOL");
  assert.equal(skeleton("ＴＳＬＡ"), "TSLA"); // fullwidth
  assert.equal(skeleton("NEW"), "NEW"); // never stripped to nothing
  assert.equal(skeleton("420"), "420");
  assert.equal(skeleton("犬"), "犬");
  assert.ok(mixedScript("рерe"));
  assert.ok(!mixedScript("PEPE"));
});

test("launch logs are reduced to token + creator by slot", () => {
  const token = A(0xaaa), creator = A(0xbbb), pair = A(0xccc);
  const log = { topics: ["0xt0", word(token), word(creator)], data: "0x" + word(pair).slice(2) + word(token).slice(2), blockNumber: "0x10", transactionHash: "0xh", logIndex: "0x1" };
  assert.equal(readSlot(log, "topic1"), token);
  assert.equal(readSlot(log, "topic2"), creator);
  assert.equal(readSlot(log, "data0"), pair);
  assert.equal(readSlot(log, "data1"), token);
  assert.equal(readSlot(log, "data5"), null);
  assert.equal(readSlot(log, "tx.from"), null);
  assert.deepEqual(parseLaunch(log, { id: "x", token: "data1", creator: "topic2" }), { token, creator, launchpad: "x", block: 16, tx: "0xh", logIndex: 1 });
  assert.equal(parseLaunch({ ...log, topics: ["0xt0", "0x" + "0".repeat(64)] }, { id: "x", token: "topic1" }), null);
});

test("ERC-20 strings decode from ABI string and bytes32", () => {
  const abiString = "0x" + (32).toString(16).padStart(64, "0") + (4).toString(16).padStart(64, "0") + Buffer.from("PEPE").toString("hex").padEnd(64, "0");
  assert.equal(decodeText(abiString), "PEPE");
  assert.equal(decodeText("0x" + Buffer.from("MKR").toString("hex").padEnd(64, "0")), "MKR");
  assert.equal(decodeText("0x"), null);
  assert.equal(decodeDecimals("0x" + (18).toString(16).padStart(64, "0")), 18);
  assert.equal(decodeDecimals("0x"), null);
});

test("backfill step stores launches and advances the cursor", async () => {
  const db = openDb(":memory:");
  const token = A(0x1), creator = A(0x2);
  const f = { id: "pons-v3", address: A(0x99), topic0: "0xt", token: "topic1", creator: "topic2", fromBlock: 100 };
  const rpc = {
    blockNumber: async () => 150,
    getLogs: async (filter, from, to) => { assert.equal(filter.address, f.address); assert.deepEqual([from, to], [100, 150]); return [{ topics: ["0xt", word(token), word(creator)], data: "0x", blockNumber: "0x7d", transactionHash: "0xh", logIndex: "0x0" }]; },
    call: async (m, [n]) => ({ timestamp: "0x" + (1000 + parseInt(n, 16)).toString(16) }),
  };
  const ing = makeIngestor({ db, rpc }, { factories: [f] });
  const r = await ing.backfillStep(f, 150);
  assert.equal(r.added, 1);
  assert.ok(r.done);
  const row = db.prepare("SELECT * FROM tokens").get();
  assert.equal(row.address, token);
  assert.equal(row.creator, creator);
  assert.equal(row.ts, 1125); // interpolated
  assert.equal((await ing.backfillStep(f, 150)).added, 0);
});

test("issuer registry: parse, add, remove with changelog", () => {
  const db = openDb(":memory:");
  const json = { assets: [
    { tokenSymbol: "TSLA", tokenName: "Tesla • Robinhood Token", tokenDecimals: 18, deployments: [{ chainId: 4663, contractAddress: "0x" + "A".repeat(40) }] },
    { tokenSymbol: "X", deployments: [{ chainId: 1, contractAddress: "0x" + "b".repeat(40) }] },
  ] };
  const list = parseAssets(json);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Tesla");
  assert.equal(list[0].address, "0x" + "a".repeat(40));
  assert.deepEqual(applyTier0(db, list), { added: 1, removed: 0, total: 1 });
  assert.deepEqual(applyTier0(db, list), { added: 0, removed: 0, total: 1 });
  assert.deepEqual(applyTier0(db, []), { added: 0, removed: 1, total: 0 });
  assert.deepEqual(db.prepare("SELECT action FROM changelog ORDER BY id").all().map((r) => r.action), ["add", "remove"]);
});

test("labels: official, same ticker, lookalike, unverified", () => {
  const db = openDb(":memory:");
  const tsla = "0x" + "a".repeat(40);
  applyTier0(db, [{ address: tsla, symbol: "TSLA", name: "Tesla", decimals: 18, source: "robinhood-registry" }]);
  addToken(db, A(1), "TSLA");
  addToken(db, A(2), "TSLA2");
  addToken(db, A(3), "PEPE");
  addToken(db, A(4), "pepe");
  const L = makeLabels(db);
  assert.equal(L.forToken(tsla).label, "official");
  assert.equal(L.forToken(tsla).sameTicker, 1);
  const dup = L.forToken(A(1));
  assert.equal(dup.label, "same_ticker");
  assert.equal(dup.official.address, tsla);
  assert.equal(L.forToken(A(2)).label, "lookalike");
  assert.equal(L.forToken(A(3)).label, "unverified");
  assert.equal(L.forToken(A(3)).sameTicker, 1);
  assert.equal(L.forToken(A(9)).label, "unknown");
  const r = L.forSymbol("$tsla");
  assert.equal(r.official.address, tsla);
  assert.equal(r.sameTicker, 1);
  assert.equal(r.similar, 1);
  assert.equal(r.others.length, 2);
  assert.ok(r.others.every((o) => o.label !== "unverified"));
  const r2 = L.forSymbol("TSLA2");
  assert.equal(r2.official, null);
  assert.equal(r2.officialForSimilarTicker.address, tsla);
  // no text calls anything a scam
  for (const l of [dup, L.forToken(A(2)), L.forToken(A(3))]) assert.ok(!/scam|fraud|rug/i.test(l.text));
});

function claimSetup() {
  const db = openDb(":memory:");
  const acct = privateKeyToAccount("0x" + "11".repeat(32));
  const other = privateKeyToAccount("0x" + "22".repeat(32));
  const token = A(0x1234);
  addToken(db, token, "MOON", { creator: null, tx: "0xlaunch" });
  const rpc = { call: async (m, p) => {
    if (m === "eth_getTransactionByHash") return { from: acct.address };
    if (m === "eth_call") return "0x";
    throw new Error(m);
  } };
  let oembed = null;
  const fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => oembed(url) });
  let t = 1_700_000_000_000;
  const claims = makeClaims({ db, rpc, verifier: (args) => verifyTypedData(args), fetch: fetchImpl, now: () => t, pendingSec: 0,
    dnsSafe: async () => ({ chainId: 4663, tokens: [token] }) });
  return { db, acct, other, token, claims, setOembed: (f) => { oembed = f; }, tick: (ms) => { t += ms; } };
}

test("claim: creator signature + X post makes a token official", async () => {
  const s = claimSetup();
  const c = await s.claims.start({ token: s.token, claimant: s.acct.address, xHandle: "@MoonCoin" });
  assert.equal(c.status, "started");
  assert.equal(c.x, "mooncoin");
  const sig = await s.acct.signTypedData(forVerify(c.typedData));
  const signed = await s.claims.sign(c.id, sig);
  assert.equal(signed.status, "signed");
  assert.equal(signed.role, "creator");
  s.setOembed(() => ({ author_url: "https://twitter.com/MoonCoin", html: `<p>official CA ${getAddress(s.token)} ${c.code}</p>` }));
  await assert.rejects(s.claims.verifyX(c.id, "https://example.com/x"), /link like/);
  const done = await s.claims.verifyX(c.id, "https://x.com/MoonCoin/status/1234567890");
  assert.equal(done.status, "official");
  assert.ok(s.db.prepare("SELECT 1 FROM official WHERE address = ?").get(s.token));
  assert.equal(makeLabels(s.db).forToken(s.token).label, "official");
  assert.equal(s.db.prepare("SELECT action FROM changelog").get().action, "add");
});

test("claim: wrong wallet, wrong author, missing code and expiry are refused", async () => {
  const s = claimSetup();
  const c = await s.claims.start({ token: s.token, claimant: s.other.address, xHandle: "mooncoin" });
  await assert.rejects(s.claims.sign(c.id, await s.other.signTypedData(forVerify(c.typedData))), /not the creator/);
  const c2 = await s.claims.start({ token: s.token, claimant: s.acct.address, xHandle: "mooncoin" });
  await assert.rejects(s.claims.sign(c2.id, await s.other.signTypedData(forVerify(c2.typedData))), /does not match/);
  await s.claims.sign(c2.id, await s.acct.signTypedData(forVerify(c2.typedData)));
  s.setOembed(() => ({ author_url: "https://twitter.com/impostor", html: `${s.token} ${c2.code}` }));
  await assert.rejects(s.claims.verifyX(c2.id, "https://x.com/impostor/status/1234567890"), /not @mooncoin/);
  s.setOembed(() => ({ author_url: "https://twitter.com/mooncoin", html: `${s.token}` }));
  await assert.rejects(s.claims.verifyX(c2.id, "https://x.com/mooncoin/status/1234567890"), /code/);
  const c3 = await s.claims.start({ token: s.token, claimant: s.acct.address, xHandle: "mooncoin" });
  s.tick(31 * 60_000);
  await assert.rejects(s.claims.sign(c3.id, await s.acct.signTypedData(forVerify(c3.typedData))), /expired/);
  await assert.rejects(s.claims.start({ token: s.token, claimant: s.acct.address }), /X handle or website/);
});

test("claim: website proof works; a second claim on the same ticker is contested; issuer tickers can't be claimed", async () => {
  const s = claimSetup();
  const c = await s.claims.start({ token: s.token, claimant: s.acct.address, website: "https://moon.example/" });
  assert.equal(c.website, "moon.example");
  await s.claims.sign(c.id, await s.acct.signTypedData(forVerify(c.typedData)));
  assert.equal((await s.claims.verifyWebsite(c.id)).status, "official");

  const rival = A(0x5678);
  addToken(s.db, rival, "MOON2", { creator: s.acct.address.toLowerCase() });
  const c2 = await s.claims.start({ token: rival, claimant: s.acct.address, website: "moon.example" });
  await s.claims.sign(c2.id, await s.acct.signTypedData(forVerify(c2.typedData)));
  // the stub website lists only the first token
  await assert.rejects(s.claims.verifyWebsite(c2.id), /does not list/);
  // a website that lists the rival: the ticker already has an official contract, so it goes to review
  const claims2 = makeClaims({ db: s.db, rpc: { call: async () => ({ from: s.acct.address }) }, verifier: () => true, dnsSafe: async () => ({ chainId: 4663, tokens: [rival] }) });
  const r = await claims2.verifyWebsite(c2.id);
  assert.equal(r.status, "contested");
  const decided = claims2.decide(c2.id, true, "original team moved to a new contract");
  assert.equal(decided.status, "official");
  assert.equal(s.db.prepare("SELECT address FROM official WHERE skel = 'MOON'").get().address, rival);

  // issuer-registered ticker
  applyTier0(s.db, [{ address: "0x" + "a".repeat(40), symbol: "TSLA", name: "Tesla", decimals: 18, source: "robinhood-registry" }]);
  const fake = A(0x9999);
  addToken(s.db, fake, "TSLA", { creator: s.acct.address.toLowerCase() });
  const c3 = await claims2.start({ token: fake, claimant: s.acct.address, website: "moon.example" });
  await claims2.sign(c3.id, "0x1234");
  const claims3 = makeClaims({ db: s.db, rpc: { call: async () => null }, verifier: () => true, dnsSafe: async () => ({ chainId: 4663, tokens: [fake] }) });
  assert.equal((await claims3.verifyWebsite(c3.id)).status, "rejected");
});

test("token list follows the Uniswap schema basics and bumps versions", () => {
  const db = openDb(":memory:");
  applyTier0(db, [
    { address: "0x" + "a".repeat(40), symbol: "TSLA", name: "Tesla, Inc.", decimals: 18, source: "robinhood-registry", logo: "https://x/y.png" },
    { address: "0x" + "b".repeat(40), symbol: "BAD SYMBOL", name: "x", decimals: 18, source: "robinhood-registry" },
  ]);
  const l = buildTokenList(db, new Date("2026-12-04T00:00:00Z"));
  assert.equal(l.tokens.length, 1);
  assert.equal(l.tokens[0].address, getAddress("0x" + "a".repeat(40)));
  assert.equal(l.tokens[0].name, "Tesla Inc.");
  assert.deepEqual(l.tokens[0].tags, ["stock"]);
  assert.ok(!/robinhood|hood/i.test(l.name));
  assert.deepEqual(listVersion(db), { major: 1, minor: 2, patch: 0 });
  applyTier0(db, []);
  assert.equal(listVersion(db).major, 3);
  assert.match(badgeSvg("official", "TSLA"), /OFFICIAL/);
  assert.ok(!badgeSvg("lookalike", "<script>").includes("<script>"));
});

test("API: check, search, token list, badge, claim errors, static path safety", async () => {
  const db = openDb(":memory:");
  const tsla = "0x" + "a".repeat(40);
  applyTier0(db, [{ address: tsla, symbol: "TSLA", name: "Tesla", decimals: 18, source: "robinhood-registry" }]);
  addToken(db, A(1), "TSLA");
  const labels = makeLabels(db);
  const claims = makeClaims({ db, rpc: { call: async () => null }, verifier: () => false });
  const server = makeApi({ db, labels, claims });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const chk = await (await fetch(`${base}/api/check/${A(1)}`)).json();
    assert.equal(chk.label, "same_ticker");
    const s = await (await fetch(`${base}/api/search?q=tsla`)).json();
    assert.equal(s.type, "symbol");
    assert.equal(s.result.official.address, tsla);
    const list = await fetch(`${base}/tokenlist.json`);
    assert.equal(list.headers.get("access-control-allow-origin"), "*");
    assert.equal((await list.json()).tokens.length, 1);
    assert.match(await (await fetch(`${base}/badge/${A(1)}.svg`)).text(), /NOT OFFICIAL/);
    const bad = await fetch(`${base}/api/claims`, { method: "POST", body: JSON.stringify({ token: "nope" }) });
    assert.equal(bad.status, 400);
    const trav = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(trav.status));
    const adm = await fetch(`${base}/api/admin/revoke`, { method: "POST", body: "{}" });
    assert.equal(adm.status, 403);
    const stats = await (await fetch(`${base}/api/stats`)).json();
    assert.equal(stats.official.issuer, 1);
  } finally { server.close(); }
});

test("claim hardening: public waiting period, dispute, proof re-check, relayer and fresh-block guards", async () => {
  const db = openDb(":memory:");
  const acct = privateKeyToAccount("0x" + "33".repeat(32));
  const me = acct.address.toLowerCase();
  const tokA = A(0xa1), tokB = A(0xb2), tokC = A(0xc3), tokD = A(0xd4);
  addToken(db, tokA, "STAR", { creator: me });
  addToken(db, tokB, "STAR", { creator: me });
  let t = 1_800_000_000_000, safe = 10_000_000, postLive = true;
  const rpc = { call: async (m) => (m === "eth_getBlockByNumber" ? { number: "0x" + safe.toString(16) } : m === "eth_call" ? "0x" : null) };
  const fetchImpl = async () => (postLive
    ? { ok: true, status: 200, json: async () => ({ author_url: "https://twitter.com/star", html: `${tokA} ${tokB} ${cur.code}` }) }
    : { ok: false, status: 404, json: async () => ({}) });
  let cur = null;
  const claims = makeClaims({ db, rpc, verifier: (a) => verifyTypedData(a), fetch: fetchImpl, now: () => t, pendingSec: 3600, relayerThreshold: 3 });
  const prove = async (token) => {
    cur = await claims.start({ token, claimant: acct.address, xHandle: "star" });
    assert.ok(cur.typedData.domain.salt, "domain is salted per deployment");
    await claims.sign(cur.id, await acct.signTypedData(forVerify(cur.typedData)));
    return claims.verifyX(cur.id, "https://x.com/star/status/1234567890");
  };

  // proven → pending, not official yet
  const a = await prove(tokA);
  assert.equal(a.status, "pending");
  assert.equal(makeLabels(db).forToken(tokA).label, "unverified");
  // window passes, proof still up → official
  t += 3601_000;
  await claims.settle();
  assert.equal(claims.get(a.id).status, "official");

  // proof disappears: first failed re-check keeps it, second revokes
  postLive = false;
  await claims.recheck();
  assert.equal(claims.get(a.id).status, "official");
  await claims.recheck();
  assert.equal(claims.get(a.id).status, "revoked");
  assert.equal(makeLabels(db).forToken(tokA).label, "unverified");
  postLive = true;

  // two proven claims on one ticker inside the window → both contested
  const b = await prove(tokB);
  assert.equal(b.status, "pending");
  db.prepare("UPDATE claims SET status = 'rejected' WHERE id = ?").run(a.id);
  const again = await prove(tokA);
  assert.equal(again.status, "contested");
  assert.equal(claims.get(b.id).status, "contested");

  // a launch newer than the safe block can't be claimed yet
  addToken(db, tokC, "NEWT", { creator: me, block: safe + 500 });
  await assert.rejects(claims.start({ token: tokC, claimant: acct.address, xHandle: "star" }), /minutes old/);

  // a wallet that "created" many tokens is treated as a shared launcher
  for (let i = 0; i < 4; i++) addToken(db, A(0xe0 + i), "SPAM" + i, { creator: me });
  addToken(db, tokD, "SOLO", { creator: me });
  const d = await claims.start({ token: tokD, claimant: acct.address, xHandle: "star" });
  await assert.rejects(claims.sign(d.id, await acct.signTypedData(forVerify(d.typedData))), /shared launcher/);
});

test("launch socials are extracted from calldata, never trusted as proof", async () => {
  const { extractSocials } = await import("../src/market.mjs");
  const hexOf = (s) => "0x" + Buffer.from(s, "latin1").toString("hex");
  const s = extractSocials(hexOf("\u0000\u0001PENGDESK\u0000ipfs://bafkreiabc\u0000https://x.com/PengDesk\u0000https://pengdesk.fun\u0000https://t.me/pengdesk\u0000"));
  assert.equal(s.x, "pengdesk");
  assert.equal(s.website, "https://pengdesk.fun");
  assert.equal(s.telegram, "pengdesk");
  assert.equal(s.metadataUri, "ipfs://bafkreiabc");
  const post = extractSocials(hexOf("https://twitter.com/someone/status/123456 "));
  assert.equal(post.x, "someone"); assert.equal(post.xPost, true);
  assert.equal(extractSocials(hexOf("https://x.com/intent/tweet")).x, null);
});

// ---------- v3 features ----------
import { maskedHash } from "../src/contract.mjs";
import { makeAlerts } from "../src/alerts.mjs";
import { makeLeaderboard } from "../src/leaderboard.mjs";
import { makeDeployers } from "../src/deployer.mjs";
import { makeWallet } from "../src/wallet.mjs";
import { encodeFunctionResult, parseAbi } from "viem";

test("masked code hash ignores per-token immutables but not real code changes", () => {
  const code = (addr, op = "00") => "0x6080" + "73" + addr + "5af4" + op;
  assert.equal(maskedHash(code("11".repeat(20))), maskedHash(code("22".repeat(20))));
  assert.notEqual(maskedHash(code("11".repeat(20))), maskedHash(code("11".repeat(20), "ff")));
});

test("address made to look like an official one is flagged", () => {
  const db = openDb(":memory:");
  const off = "0x322f0929c4625ed5bad873c95208d54e1c003b2d";
  addToken(db, off, "TSLA", { launchpad: "registry" });
  db.prepare("INSERT INTO official (address, skel, key, tier, source, since) VALUES (?, 'TSLA', 'TSLA', 0, 'robinhood-registry', 1)").run(off);
  const labels = makeLabels(db);
  assert.equal(labels.forToken("0x322f000000000000000000000000000000003b2d").addressLookalike.address, off);
  assert.equal(labels.forToken(off).addressLookalike, undefined);
  assert.equal(labels.forToken("0x9999000000000000000000000000000000003b2d").addressLookalike, undefined);
});

test("RSS lists every contract using the ticker, each labelled", () => {
  const db = openDb(":memory:");
  const labels = makeLabels(db);
  const alerts = makeAlerts({ labels });
  addToken(db, A(1), "PEPE", { block: 10 });
  addToken(db, A(2), "PEPE2", { block: 11 });
  const x = alerts.rss("PEPE");
  assert.match(x, /<rss version="2.0">[\s\S]*<item>/);
  assert.match(x, new RegExp(A(1)));
});

test("leaderboard counts launches and reused tickers per address and launchpad", () => {
  const db = openDb(":memory:");
  const now = Math.floor(Date.now() / 1000);
  addToken(db, A(1), "AAA", { creator: A(100), block: 1, ts: now - 100, launchpad: "pons-v2" });
  addToken(db, A(2), "AAA", { creator: A(100), block: 2, ts: now - 50, launchpad: "pons-v2" });
  addToken(db, A(3), "BBB", { creator: A(200), block: 3, ts: now - 10, launchpad: "flap" });
  const b = makeLeaderboard({ db }).board(24);
  assert.equal(b.launches, 3);
  assert.deepEqual(b.launchers[0], { address: A(100), launches: 2, reused: 1, reusedPct: 50, launchpads: ["Pons v2"] });
});

test("deployer profile counts tokens and reused tickers from the index", async () => {
  const db = openDb(":memory:");
  const labels = makeLabels(db);
  const rpc = { call: async (m) => (m === "eth_getCode" ? "0x" : "0x5") };
  const d = makeDeployers({ db, rpc, labels });
  addToken(db, A(1), "AAA", { creator: A(9), block: 1 });
  addToken(db, A(2), "AAA", { creator: A(100), block: 2 });
  addToken(db, A(3), "CCC", { creator: A(100), block: 3 });
  const p = await d.forToken(A(2));
  assert.equal(p.address, A(100));
  assert.equal(p.launches, 2);
  assert.equal(p.reusedTicker.n, 1);
  assert.equal(p.account.kind, "wallet");
});

test("wallet check reports copies the wallet holds", async () => {
  const db = openDb(":memory:");
  const off = A(1);
  addToken(db, off, "TSLA", { launchpad: "registry" });
  db.prepare("INSERT INTO official (address, skel, key, tier, source, since) VALUES (?, 'TSLA', 'TSLA', 0, 'robinhood-registry', 1)").run(off);
  addToken(db, A(2), "TSLA", { ts: Math.floor(Date.now() / 1000) });
  const labels = makeLabels(db);
  const MC = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);
  const rpc = { call: async () => encodeFunctionResult({ abi: MC, functionName: "aggregate3", result: [
    { success: true, returnData: "0x" + (0n).toString(16).padStart(64, "0") },
    { success: true, returnData: "0x" + (5n * 10n ** 18n).toString(16).padStart(64, "0") }] }) };
  const r = await makeWallet({ db, rpc, labels }).check(A(77));
  assert.equal(r.summary.copies, 1);
  assert.equal(r.items[0].address, A(2));
  assert.equal(r.items[0].balance, 5);
});

import { delegates } from "../src/contract.mjs";
import { makeLarp } from "../src/larp.mjs";
import { bidiOverride } from "../src/normalize.mjs";

test("tickers read the way the screen shows them: right-to-left overrides and other-script lookalikes", () => {
  assert.equal(tickerKey("‮ALST"), "TSLA");          // stored reversed, shown as TSLA
  assert.ok(bidiOverride("‮ALST") && mixedScript("‮ALST"));
  assert.equal(skeleton("ꓔꓢꓡꓮ"), "TSLA");               // Lisu letters
  assert.equal(skeleton("ŦSLA"), "TSLA");                 // stroked Latin
  assert.equal(skeleton("ՍЅᎠТ"), "USDT");                 // Armenian, Cyrillic, Cherokee
  assert.ok(mixedScript("ՍЅᎠТ"));
  assert.ok(!mixedScript("中文PEPE") && !mixedScript("TSLA"));
});

test("a contract that can run other code is told apart from push data", () => {
  assert.equal(delegates("0x6080f4"), true);              // DELEGATECALL opcode
  assert.equal(delegates("0x7f" + "f4".repeat(32)), false); // 0xf4 bytes inside PUSH32 data only
});

test("claims check: a borrowed name and a famous X account are reported as facts", async () => {
  const db = openDb(":memory:");
  const labels = makeLabels(db);
  addToken(db, A(7), "VLAD", { name: "Vlad Tenev Mascot" });
  const larp = makeLarp({ db, labels, logos: null, market: { socials: async () => ({ x: "vladtenev", xPost: false }) } });
  const r = await larp.check(A(7));
  const ids = r.facts.filter((f) => f.status === "warn").map((f) => f.id);
  assert.ok(ids.includes("name") && ids.includes("x"));
  assert.ok(!JSON.stringify(r).toLowerCase().includes("scam"));
});

import { makeLogos } from "../src/logos.mjs";
test("logo store starts when some logos had no usable picture hash", () => {
  const db = openDb(":memory:");
  db.exec("CREATE TABLE IF NOT EXISTS socials (address TEXT PRIMARY KEY, json TEXT)");
  makeLogos({ db, dir: "C:/nonexistent-pinnedca-test" });
  db.prepare("INSERT INTO logos (address, file, type, src, at, hash) VALUES (?, ?, ?, ?, ?, ?)").run(A(1), "a.webp", "image/webp", "x", 1, "");
  db.prepare("INSERT INTO logos (address, file, type, src, at, hash) VALUES (?, ?, ?, ?, ?, ?)").run(A(2), "b.webp", "image/webp", "x", 1, "00ff00ff00ff00ff");
  db.prepare("INSERT INTO logos (address, file, type, src, at, hash) VALUES (?, ?, ?, ?, ?, ?)").run(A(3), "c.webp", "image/webp", "x", 1, "00ff00ff00ff00fe");
  const logos = makeLogos({ db, dir: "C:/nonexistent-pinnedca-test" });
  assert.deepEqual(logos.samePicture(A(2)), [A(3)]);
  assert.equal(logos.samePicture(A(1)), null);
});

test("a memecoin that only shares a stock token's ticker is told apart from an imitation of the stock", () => {
  const db = openDb(":memory:");
  addToken(db, A(20), "BULL", { name: "Webull", launchpad: "registry" });
  db.prepare("INSERT INTO official (address, skel, key, tier, source, since) VALUES (?, 'BULL', 'BULL', 0, 'robinhood-registry', 1)").run(A(20));
  addToken(db, A(21), "BULL", { name: "The Bull", block: 5 });
  addToken(db, A(22), "BULL", { name: "Webull Official", block: 6 });
  const labels = makeLabels(db);
  assert.equal(labels.forToken(A(21)).stockTickerOnly, true);
  assert.equal(labels.forToken(A(22)).stockTickerOnly, undefined);
  assert.equal(labels.forToken(A(22)).label, "same_ticker");
});

test("a claim under review can't leave review by proving itself again", async () => {
  const s = claimSetup();
  const c = await s.claims.start({ token: s.token, claimant: s.acct.address, xHandle: "mooncoin" });
  await s.claims.sign(c.id, await s.acct.signTypedData(forVerify(c.typedData)));
  s.db.prepare("UPDATE claims SET status = 'contested', x_ok = 1 WHERE id = ?").run(c.id);
  s.setOembed(() => ({ author_url: "https://twitter.com/mooncoin", html: `<p>${getAddress(s.token)} ${c.code}</p>` }));
  await assert.rejects(s.claims.verifyX(c.id, "https://x.com/mooncoin/status/1234567890"), /under review/);
  await assert.rejects(s.claims.verifyWebsite(c.id), /under review|no website/);
  assert.equal(s.db.prepare("SELECT status FROM claims WHERE id = ?").get(c.id).status, "contested");
});

import { publicLookup, safeFetch, privateAddress } from "../src/safe-net.mjs";
test("outbound requests refuse private addresses at connect time", async () => {
  assert.ok(privateAddress("127.0.0.1") && privateAddress("::ffff:10.0.0.1") && privateAddress("169.254.169.254") && !privateAddress("1.1.1.1"));
  await assert.rejects(new Promise((res, rej) => publicLookup("localhost", {}, (e, a) => (e ? rej(e) : res(a)))), /private/);
  await assert.rejects(safeFetch("http://127.0.0.1:8790/api/health"), /private/);
  await assert.rejects(safeFetch("http://localhost:8790/api/health"), /private/);
});
