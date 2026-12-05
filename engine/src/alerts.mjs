// Alerts: a public RSS feed per ticker. Every new contract that takes the ticker shows up, each with its label.
import { config } from "./config.mjs";

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const xml = (s) => String(s ?? "").replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

export function makeAlerts({ labels }) {
  // RSS: the newest contracts using a ticker, each with its label
  function rss(ticker) {
    const r = labels.forSymbol(ticker, { limit: 30 });
    if (!r) return null;
    const items = [...(r.official ? [{ ...r.official, label: "official" }] : []), ...r.others].map((o) => {
      const t = o.label === "official" ? `OFFICIAL $${o.symbol}` : o.label === "unverified" ? `$${o.symbol} (unverified)` : `NOT OFFICIAL: $${o.symbol}`;
      return `<item><title>${xml(t)} ${xml(short(o.address))}</title><link>${xml(`${config.siteUrl}/?q=${o.address}`)}</link><guid isPermaLink="false">${o.address}</guid>${o.ts ? `<pubDate>${new Date(o.ts * 1000).toUTCString()}</pubDate>` : ""}<description>${xml(`${o.name || ""} · ${o.launchpadName || ""} · ${o.address}`)}</description></item>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xml(`$${r.key} contracts · ${config.productName}`)}</title><link>${xml(`${config.siteUrl}/?q=${r.key}`)}</link><description>${xml(`Every contract using $${r.key} on Robinhood Chain, newest first, and which one is official.`)}</description>${items.join("")}</channel></rss>`;
  }

  return { rss };
}
