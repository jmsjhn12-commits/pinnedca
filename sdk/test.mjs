import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, PinnedCAError } from "./index.mjs";

const fake = (routes) => async (url) => {
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  const hit = Object.entries(routes).find(([p]) => path.startsWith(p));
  return hit ? { ok: true, status: 200, json: async () => hit[1] } : { ok: false, status: 404, json: async () => ({ error: "not found" }) };
};

test("check() labels a contract and isOfficial() reads it", async () => {
  const c = createClient({ baseUrl: "http://x", fetch: fake({ "/api/check/0x322f": { label: "official", symbol: "TSLA" } }) });
  assert.equal((await c.check("0x322f0929c4625ed5bad873c95208d54e1c003b2d")).symbol, "TSLA");
  assert.equal(await c.isOfficial("0x322f0929c4625ed5bad873c95208d54e1c003b2d"), true);
});

test("check() refuses a shortened address instead of guessing", () => {
  const c = createClient({ baseUrl: "http://x", fetch: fake({}) });
  assert.throws(() => c.check("0x322f…3b2d"), PinnedCAError);
});

test("resolve() strips a leading $ and API errors surface with their status", async () => {
  let seen = "";
  const c = createClient({ baseUrl: "http://x/", fetch: async (u) => { seen = u; return { ok: false, status: 429, json: async () => ({ error: "too many requests" }) }; } });
  await assert.rejects(c.resolve("$WARREN"), (e) => e.status === 429 && /too many/.test(e.message));
  assert.match(seen, /^http:\/\/x\/api\/resolve\?symbol=WARREN/);
});
