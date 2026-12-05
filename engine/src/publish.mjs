// Publisher: the official contracts as a standard Uniswap Token List, plus an SVG badge.
import { getAddress } from "viem";
import { config, CHAIN_ID } from "./config.mjs";

// token-lists schema limits (uniswap/token-lists): symbol no spaces ≤20, name ≤60 with a restricted charset
const SYMBOL_OK = /^\S{1,20}$/;
const NAME_RE = /[^ \w.'+\-%/À-ÖØ-öø-ÿ:&[\]()]/g;

export function listVersion(db) {
  const rows = db.prepare("SELECT action FROM changelog ORDER BY id").all();
  let major = 1, minor = 0, patch = 0;
  for (const r of rows) {
    if (r.action === "remove") { major++; minor = 0; patch = 0; } else if (r.action === "add") minor++;
  }
  return { major, minor, patch };
}

export function buildTokenList(db, now = new Date()) {
  const rows = db.prepare(`SELECT o.address, o.tier, o.source, o.logo, t.symbol, t.name, t.decimals
    FROM official o JOIN tokens t ON t.address = o.address ORDER BY o.tier, t.symbol`).all();
  const tokens = [];
  for (const r of rows) {
    if (!r.symbol || !SYMBOL_OK.test(r.symbol) || r.decimals == null) continue;
    const name = (r.name || r.symbol).replace(NAME_RE, "").trim().slice(0, 60) || r.symbol;
    const tags = r.tier === 0 ? [r.source === "robinhood-registry" ? "stock" : "base"] : ["creator-verified"];
    const t = { chainId: CHAIN_ID, address: getAddress(r.address), name, symbol: r.symbol, decimals: r.decimals, tags };
    if (r.logo && /^https:\/\//.test(r.logo)) t.logoURI = r.logo;
    tokens.push(t);
  }
  return {
    name: `${config.productName} Official`,
    timestamp: now.toISOString(),
    version: listVersion(db),
    keywords: ["official", "verified", "anti-duplicate"],
    tags: {
      stock: { name: "Stock token", description: "Listed in the issuer's public stock-token registry" },
      base: { name: "Base asset", description: "Chain base asset from official chain documentation" },
      "creator-verified": { name: "Creator verified", description: "Creator wallet signature plus a public post from the project" },
    },
    logoURI: `${config.siteUrl}/icon-256.png`,
    tokens,
  };
}

const COLORS = { official: ["#0f9d58", "OFFICIAL"], same_ticker: ["#d93025", "NOT OFFICIAL"], lookalike: ["#d93025", "LOOKALIKE"], unverified: ["#9aa0a6", "UNVERIFIED"], unknown: ["#9aa0a6", "UNKNOWN"] };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function badgeSvg(label, symbol, address = "") {
  const [color, text] = COLORS[label] || COLORS.unknown;
  const ca = /^0x[0-9a-f]{40}$/i.test(address) ? ` · ${address.slice(0, 6)}…${address.slice(-4)}` : "";
  const left = config.productName, right = symbol ? `${text} · $${String(symbol).replace(/[\u202A-\u202E\u2066-\u2069]/g, "").slice(0, 12)}${ca}` : text;
  const lw = 8 + left.length * 7, rw = 10 + right.length * 7;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + rw}" height="20" role="img" aria-label="${esc(left)}: ${esc(right)}">
<rect width="${lw}" height="20" fill="#24292f"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/>
<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="6" y="14">${esc(left)}</text><text x="${lw + 5}" y="14">${esc(right)}</text></g></svg>`;
}
