// LARP check: does anything back up who a token says it is? Each check is a fact with a source, never a verdict on people.
// Claims come from the token itself (name, symbol, logo, links in its launch data); answers come from the chain,
// PinnedCA's own index, the linked post (X oEmbed), the domain registry (RDAP), the website and GitHub.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { safeFetch } from "./safe-net.mjs";

const DAY = 86_400_000;
// names people borrow most; long ones match inside words ("therobinhoodawards"), short ones only as whole words
const NAMES = [
  ["robinhood", "Robinhood", true], ["tenev", "Vlad Tenev (Robinhood CEO)", true], ["vlad", "Vlad Tenev (Robinhood CEO)", false],
  ["baiju", "Baiju Bhatt (Robinhood co-founder)", false], ["elon", "Elon Musk", false], ["musk", "Elon Musk", false],
  ["spacex", "SpaceX", true], ["starlink", "Starlink", true], ["trump", "Donald Trump", false], ["openai", "OpenAI", true],
  ["chatgpt", "ChatGPT", true], ["grok", "Grok (xAI)", false], ["xai", "xAI", false], ["coinbase", "Coinbase", true],
  ["binance", "Binance", true], ["blackrock", "BlackRock", true], ["vitalik", "Vitalik Buterin", true],
];
const HANDLES = {
  robinhoodapp: "Robinhood", robinhood: "Robinhood", vladtenev: "Vlad Tenev (Robinhood CEO)", baijubhatt: "Baiju Bhatt",
  elonmusk: "Elon Musk", spacex: "SpaceX", starlink: "Starlink", tesla: "Tesla", nvidia: "NVIDIA", openai: "OpenAI",
  xai: "xAI", grok: "Grok", realdonaldtrump: "Donald Trump", coinbase: "Coinbase", brian_armstrong: "Brian Armstrong",
  binance: "Binance", cz_binance: "CZ", blackrock: "BlackRock", vitalikbuterin: "Vitalik Buterin",
};
const BRAND_SITES = ["robinhood.com", "x.com", "twitter.com", "tesla.com", "spacex.com", "nvidia.com", "openai.com", "x.ai",
  "coinbase.com", "binance.com", "blackrock.com", "apple.com", "google.com", "youtube.com", "instagram.com", "tiktok.com"];
const GENERIC = new Set(["global", "applied", "digital", "dollar", "wrapped", "ether", "energy", "group", "holdings", "capital",
  "technologies", "systems", "therapeutics", "semiconductor", "international", "financial", "health", "power", "networks"]);

const ADDR_RE = /0x[0-9a-fA-F]{40}/g;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const words = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

function privateIp(ip) {
  if (isIP(ip) === 6) return /^(::1?$|fc|fd|fe[89ab]|ff|::ffff:(127|10|192\.168|169\.254)\.)/i.test(ip);
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/.test(ip);
}

export function makeLarp({ db, labels, logos, market, log = () => {}, fetchImpl = safeFetch }) {
  const getTok = db.prepare("SELECT address, symbol, name, launchpad, creator, block, ts, tx FROM tokens WHERE address = ?");
  const offAddr = db.prepare("SELECT o.address, t.symbol FROM official o JOIN tokens t ON t.address = o.address WHERE o.address = ?");
  const offByX = db.prepare("SELECT o.address, t.symbol FROM official o JOIN tokens t ON t.address = o.address WHERE o.x_handle = ?");
  const offSites = () => db.prepare("SELECT o.address, o.website, t.symbol FROM official o JOIN tokens t ON t.address = o.address WHERE o.website IS NOT NULL AND o.website <> ''").all();
  const registry = db.prepare("SELECT address, symbol, name FROM tokens WHERE launchpad = 'registry'").all()
    .map((r) => ({ ...r, phrase: words(r.name) })).filter((r) => r.phrase.length >= 5 && !GENERIC.has(r.phrase));
  const isOfficial = (a) => !!offAddr.get(a);
  const cache = new Map();

  // fetch a public https page or API: no private hosts, at most 3 redirects (each re-checked), capped body
  async function getText(url, { max = 512_000, accept = "text/html,application/json", timeout = 8000 } = {}) {
    let u = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
      if (u.protocol !== "https:" || u.port || isIP(u.hostname) || !u.hostname.includes(".")) throw new Error("not a public https address");
      const addrs = await lookup(u.hostname, { all: true });
      if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error("private address");
      const r = await fetchImpl(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(timeout), headers: { accept, "user-agent": "PinnedCA-checker/1.0" }, maxBytes: max * 2 });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { u = new URL(r.headers.get("location"), u); continue; }
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
      const reader = r.body.getReader(); const parts = []; let n = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; parts.push(Buffer.from(value)); if (n > max) { reader.cancel().catch(() => {}); break; } }
      return { text: Buffer.concat(parts).toString("utf8"), url: u.toString() };
    }
    throw new Error("too many redirects");
  }

  async function check(address) {
    address = address.toLowerCase();
    const hit = cache.get(address);
    if (hit && Date.now() - hit.at < 30 * 60_000) return { ...hit, cached: true };
    const t = getTok.get(address);
    if (!t) return null;
    const official = isOfficial(address) || t.launchpad === "registry";
    const launchedAt = t.ts ? t.ts * 1000 : null;
    const facts = [];
    const add = (id, status, title, why, link = null) => facts.push({ id, status, title, why, link });

    // 1. the name: a company or person it doesn't come from
    const nm = `${words(t.name)} ${words(t.symbol)}`, wl = ` ${nm} `;
    const named = new Map();
    for (const [w, who, inside] of NAMES) if (inside ? nm.replace(/ /g, "").includes(w) : wl.includes(` ${w} `)) named.set(who, null);
    for (const r of registry) if (r.address !== address && wl.includes(` ${r.phrase} `)) named.set(r.name, r);
    if (official) add("name", "ok", "Official contract", "This is the contract PinnedCA lists as official for its ticker, so its name is its own.");
    else if (named.size) for (const [who, reg] of named) {
      add("name", "warn", `Uses the name of ${who}`, reg
        ? `${who}'s own token on this chain is $${reg.symbol} (${short(reg.address)}), from the issuer registry. This is a different contract.`
        : `Nothing on-chain links this contract to ${who}. Anyone can put any name on a token.`, reg ? `/?q=${reg.address}` : null);
    }
    else add("name", "ok", "No borrowed name found", "The name and ticker don't match a company or person on our watch list or in the issuer registry.");

    // 2. the picture: the same image as an official contract, or as many others
    if (logos?.logo) await logos.logo(address).catch(() => null); // stores (and hashes) the logo if we haven't yet
    const same = logos?.samePicture ? logos.samePicture(address) : null;
    if (same == null) add("logo", "info", "Logo not compared", "We couldn't keep a copy of its logo (none declared, or its host only serves browsers), so its picture couldn't be compared.");
    else {
      const offSame = same.filter((a) => isOfficial(a)).map((a) => offAddr.get(a));
      if (!official && offSame.length) add("logo", "warn", `Same picture as the official $${offSame[0].symbol}`, `Its logo matches the logo of the official $${offSame.map((o) => o.symbol).join(", $")} contract (${short(offSame[0].address)}). A copied picture is the usual sign of a copy.`, `/?q=${offSame[0].address}`);
      else if (same.length >= 3) add("logo", official ? "info" : "warn", `Same picture as ${same.length} other contracts`, `This exact image is also used by ${same.slice(0, 3).map(short).join(", ")}${same.length > 3 ? " and others" : ""}.`, `/?q=${same[0]}`);
      else if (same.length) add("logo", "info", `Same picture as ${same.length} other contract${same.length > 1 ? "s" : ""}`, `Also used by ${same.map(short).join(", ")}.`, `/?q=${same[0]}`);
      else add("logo", "ok", "Picture not reused", "No other contract we index uses this image.");
    }

    // 3-5. what it links to in its launch data
    const s = await market.socials(address).catch(() => null);
    if (!s) add("links", "info", "Launch links not read", "The launch transaction couldn't be read right now.");
    else {
      const linksTo = [s.x && "@" + s.x, s.website, s.github].filter(Boolean);
      if (!linksTo.length) add("links", "info", "No links in the launch data", "The token declares no X account, website or repo, so there's no claim to check.");
      if (s.x) await checkX(s, t, address, official, launchedAt, add);
      if (s.github) await checkGithub(s.github, launchedAt, add);
      if (s.website) await checkWebsite(s.website, t, address, launchedAt, add);
    }

    const warn = facts.filter((f) => f.status === "warn").length;
    const out = { address, at: Date.now(), official, warn, facts,
      summary: warn ? `${warn} claim${warn > 1 ? "s" : ""} not backed by anything we could find` : "Nothing it claims is contradicted by what we could check" };
    cache.set(address, out);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return out;
  }

  async function checkX(s, t, address, official, launchedAt, add) {
    const who = HANDLES[s.x];
    const borrowed = offByX.all(s.x).filter((o) => o.address !== address);
    if (borrowed.length) add("x", "warn", `Lists @${s.x}, the account of the official $${borrowed[0].symbol}`, `That X account is proven for the official $${borrowed[0].symbol} contract (${short(borrowed[0].address)}), not this one.`, `/?q=${borrowed[0].address}`);
    else if (who && !official) add("x", "warn", `Lists @${s.x}, the account of ${who}`, `Launch data can name any account. It doesn't show ${who} made or backs this token.`, `https://x.com/${s.x}`);
    else add("x", "info", `Lists @${s.x}`, "Self-declared in the launch data. It isn't proof the account runs this token.", `https://x.com/${s.x}`);
    if (!s.xPost) return;
    // the linked post itself: who wrote it, does it name this contract, was it written before the token existed
    const m = /x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/i.exec(s.xPostUrl || "") || null;
    if (!m) return;
    try {
      const r = await getText(`https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(`https://twitter.com/${m[1]}/status/${m[2]}`)}`, { accept: "application/json", max: 64_000 });
      const j = JSON.parse(r.text);
      const html = String(j.html || "").toLowerCase();
      const when = Date.parse((/>([A-Z][a-z]+ \d{1,2}, \d{4})<\/a><\/blockquote>/.exec(j.html || "") || [])[1] || "");
      if (!html.includes(address)) add("xpost", "warn", "The linked post doesn't name this contract", `The post by @${(j.author_url || "").split("/").pop()} never shows ${short(address)}.`, s.xPostUrl);
      else add("xpost", "ok", "The linked post names this contract", `The post by @${(j.author_url || "").split("/").pop()} shows this exact address.`, s.xPostUrl);
      if (when && launchedAt && when + DAY < launchedAt) add("xpost-date", "warn", "The linked post is older than the token", "It was posted before this contract existed, so it can't be about it.", s.xPostUrl);
    } catch (e) { add("xpost", "info", "Linked post not readable", `X didn't return the post (${e.message}). It may be deleted or private.`, s.xPostUrl); }
  }

  async function checkWebsite(site, t, address, launchedAt, add) {
    let host;
    try { host = new URL(site).hostname.replace(/^www\./, "").toLowerCase(); } catch { return; }
    const brand = BRAND_SITES.find((d) => host === d || host.endsWith("." + d));
    const offSite = offSites().find((o) => { try { return new URL(/^https?:/.test(o.website) ? o.website : "https://" + o.website).hostname.replace(/^www\./, "") === host; } catch { return false; } });
    if (offSite && offSite.address !== address) { add("site", "warn", `Website is the official $${offSite.symbol} site`, `${host} is proven for the official $${offSite.symbol} contract (${short(offSite.address)}), not this one.`, `/?q=${offSite.address}`); return; }
    if (brand) { add("site", "warn", `Website points to ${host}`, `${host} is a big company's or platform's site, not a page this token runs.`, site); return; }
    // domain age (RDAP): when the name was registered compared with the launch
    const domain = host.split(".").slice(-2).join(".");
    try {
      const r = await getText(`https://rdap.org/domain/${domain}`, { accept: "application/rdap+json,application/json", max: 200_000 });
      const ev = (JSON.parse(r.text).events || []).find((e) => e.eventAction === "registration");
      const reg = ev ? Date.parse(ev.eventDate) : NaN;
      if (reg) {
        const days = launchedAt ? Math.round((launchedAt - reg) / DAY) : null;
        add("domain", "info", `Domain registered ${new Date(reg).toISOString().slice(0, 10)}`, days == null ? `${domain}` : days >= 0 ? `${days} day${days === 1 ? "" : "s"} before the token launched.` : `${-days} day${days === -1 ? "" : "s"} after the token launched.`, `https://rdap.org/domain/${domain}`);
      }
    } catch { /* registry without RDAP: say nothing */ }
    // does the site show this contract, or a different one with the same ticker?
    try {
      const { text } = await getText(site);
      const found = [...new Set((text.match(ADDR_RE) || []).map((a) => a.toLowerCase()))];
      const sameTick = found.map((a) => getTok.get(a)).filter((x) => x && x.address !== address && words(x.symbol) === words(t.symbol));
      if (found.includes(address)) add("site-ca", "ok", "Website shows this contract", `${host} includes ${short(address)}.`, site);
      else if (sameTick.length) add("site-ca", "warn", "Website shows a different contract", `${host} shows ${short(sameTick[0].address)}, another $${sameTick[0].symbol} contract, and not this one.`, `/?q=${sameTick[0].address}`);
      else add("site-ca", "info", "Website doesn't show this contract", `${host} loaded, but no contract address in it matches this one. Sites that load the address with scripts can't be read this way.`, site);
    } catch (e) { add("site-ca", "info", "Website didn't load", `${host}: ${e.message}.`, site); }
  }

  async function checkGithub(repo, launchedAt, add) {
    const m = /github\.com\/([\w.-]{1,40})\/([\w.-]{1,100})/i.exec(repo);
    if (!m) return;
    try {
      const { text } = await getText(`https://api.github.com/repos/${m[1]}/${m[2].replace(/\.git$/, "")}`, { accept: "application/vnd.github+json", max: 200_000 });
      const j = JSON.parse(text);
      const created = Date.parse(j.created_at);
      if (j.fork) add("repo", "warn", `Repo is a fork of ${j.parent?.full_name || "another repo"}`, "Its code was copied from an existing project; check what was actually changed.", j.html_url);
      const days = launchedAt && created ? Math.round((launchedAt - created) / DAY) : null;
      add("repo-age", days != null && days < 2 ? "warn" : "info", `Repo created ${new Date(created).toISOString().slice(0, 10)}`,
        `${days == null ? "" : days >= 0 ? `${days} day${days === 1 ? "" : "s"} before the token launched. ` : "After the token launched. "}${j.stargazers_count} stars, last push ${String(j.pushed_at).slice(0, 10)}.`, j.html_url);
    } catch (e) { add("repo", e.status === 404 ? "warn" : "info", e.status === 404 ? "Linked repo doesn't exist" : "Repo not readable", e.status === 404 ? `${m[1]}/${m[2]} isn't on GitHub (deleted, private or never made).` : `GitHub didn't answer (${e.message}).`, repo); }
  }

  return { check };
}
