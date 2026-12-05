// pinnedca: which contract is the official one for a ticker on Robinhood Chain (chain id 4663).
// Thin client for the public PinnedCA API. No dependencies; needs a runtime with fetch (Node 18+, browsers, Bun, Deno).

export const DEFAULT_BASE = "https://pinnedca.com";
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export class PinnedCAError extends Error {
  constructor(message, status) { super(message); this.name = "PinnedCAError"; this.status = status; }
}

export function createClient({ baseUrl, fetch: f = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const base = String(baseUrl || (typeof process !== "undefined" && process.env?.PINNEDCA_API) || DEFAULT_BASE).replace(/\/+$/, "");
  if (typeof f !== "function") throw new PinnedCAError("no fetch available: pass { fetch } or use Node 18+");

  async function get(path) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await f(base + path, { headers: { accept: "application/json" }, signal: ctl.signal });
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new PinnedCAError(body?.error || `request failed (${r.status})`, r.status);
      return body;
    } catch (e) {
      if (e.name === "AbortError") throw new PinnedCAError(`timed out after ${timeoutMs} ms`);
      throw e;
    } finally { clearTimeout(timer); }
  }

  return {
    baseUrl: base,
    /** Label one contract: official | same_ticker | lookalike | unverified | pending | unknown, plus the official contract when there is one. */
    check(address) {
      if (!ADDR.test(String(address))) throw new PinnedCAError("check() needs a full 0x address (42 characters)");
      return get(`/api/check/${address}`);
    },
    /** The official contract for a ticker (or null), how many other contracts use it, and the newest of them. */
    resolve(ticker, { limit = 25 } = {}) {
      return get(`/api/resolve?symbol=${encodeURIComponent(String(ticker).replace(/^\$/, ""))}&limit=${limit}`);
    },
    /** Anything a person would paste: a ticker, a full address, a shortened 0x12ab…cd34 address, or a link that contains an address. */
    search(query) { return get(`/api/search?q=${encodeURIComponent(String(query))}`); },
    /** Every official contract, in the Uniswap token-list format. */
    tokenList() { return get("/tokenlist.json"); },
    /** Index status: contracts indexed, official count, live block. */
    stats() { return get("/api/stats"); },
    /** True only when this exact contract is the official one for its ticker. */
    async isOfficial(address) { return (await this.check(address)).label === "official"; },
  };
}

const shared = createClient();
export const check = (a) => shared.check(a);
export const resolve = (t, o) => shared.resolve(t, o);
export const search = (q) => shared.search(q);
export const tokenList = () => shared.tokenList();
export const isOfficial = (a) => shared.isOfficial(a);
