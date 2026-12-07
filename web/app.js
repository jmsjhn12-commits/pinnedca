import { makeEye } from "/eye.js?v=4";
import { tickerKey, skeleton, mixedScript } from "/lib/normalize.mjs";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STILL = matchMedia("(prefers-reduced-motion: reduce)").matches;
const EXPLORER = "https://robinhoodchain.blockscout.com";
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function ago(ts) {
  if (!ts) return "—";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
const when = (ts) => (ts ? new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");

async function api(path, opts) {
  const r = await fetch(path, opts);
  let j = null;
  try { j = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) throw new Error(j?.error || `Request failed (${r.status})`);
  return j;
}

const STATUS = {
  official: { dot: "g", text: "Official" },
  same_ticker: { dot: "m", text: "Not official · same ticker" },
  lookalike: { dot: "m", text: "Not official · lookalike" },
  unverified: { dot: "s", text: "Unverified" },
  unknown: { dot: "s", text: "Not indexed yet" },
  pending: { dot: "s", text: "Reading its ticker…" },
};
const GLYPH = { g: "✓", m: "✕" };
const pill = (label) => { const s = STATUS[label] || STATUS.unknown; return `<span class="pill p-${s.dot}"><i class="dot ${s.dot}"></i>${GLYPH[s.dot] ? `<b aria-hidden="true">${GLYPH[s.dot]}</b>` : ""}${s.text}</span>`; };

// ---------- token identity: the logo the token itself declares, never an invented image ----------
// While a logo loads, or when the token has none, the tile shows the ticker's first letters and says so.
// LOGO_V changes the URL so browsers drop "no logo" answers cached by older versions
const LOGO_V = 3, LOGO_RETRY_MS = 120_000;
const noLogo = new Map(); // address -> when it failed; asked again after LOGO_RETRY_MS
const logoFailed = (a) => { const t = noLogo.get(a); if (t && Date.now() - t > LOGO_RETRY_MS) noLogo.delete(a); return noLogo.has(a); };
function avatar(t, size = 28) {
  const a = (t?.address || "").toLowerCase();
  const ring = t?.label === "official" ? " ok" : t?.label === "same_ticker" || t?.label === "lookalike" ? " bad" : "";
  const sym = String(t?.symbol || "").replace(/[^\p{L}\p{N}]/gu, "").slice(0, size >= 40 ? 3 : 2).toUpperCase() || "?";
  const img = a && !logoFailed(a) ? `<img src="/api/logo/${a}?v=${LOGO_V}" alt="" loading="${size <= 18 ? "eager" : "lazy"}" decoding="async" referrerpolicy="no-referrer" data-logo="${a}">` : "";
  return `<span class="av${ring}${img ? "" : " none"}" style="--s:${size}px" title="${img ? "" : "No logo available: the token declares none, or the host it names is offline"}"><span class="av-t">${esc(sym)}</span>${img}</span>`;
}
// a logo that fails is not asked for again for 2 minutes (the feed re-renders every few seconds)
document.addEventListener("error", (e) => {
  const im = e.target; if (!(im instanceof HTMLImageElement) || !im.dataset.logo) return;
  noLogo.set(im.dataset.logo, Date.now()); im.parentElement?.classList.add("none"); im.parentElement?.setAttribute("title", "No logo available: the token declares none, or the host it names is offline"); im.remove();
}, true);
document.addEventListener("load", (e) => { const im = e.target; if (im instanceof HTMLImageElement && im.dataset.logo) im.classList.add("on"); }, true);

const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#e879f9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/></svg>',
};
const addrBlock = (a) => `<span class="addr">${esc(a)}<button class="icon-btn" type="button" data-copy="${esc(a)}" aria-label="Copy address">${ICON.copy}</button><a class="icon-btn" href="${EXPLORER}/address/${esc(a)}" target="_blank" rel="noopener" aria-label="Open in explorer">${ICON.ext}</a></span>`;

// ---------- toast + copy ----------
let toastT = 0;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 1800); }
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy],[data-copy-from]");
  if (!b) return;
  const text = b.dataset.copy ?? $(`#${b.dataset.copyFrom}`)?.textContent ?? "";
  try { await navigator.clipboard.writeText(text); } catch { return toast("Copy failed: select and copy manually"); }
  const old = b.innerHTML;
  b.classList.add("ok");
  if (b.classList.contains("icon-btn")) b.innerHTML = ICON.check; else b.textContent = "Copied ✓";
  toast("Copied");
  setTimeout(() => { b.classList.remove("ok"); b.innerHTML = old; }, 1400);
});

// ---------- nav, announce, reveal ----------
$(".menu-btn").addEventListener("click", (e) => { const open = $(".nav").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", open); });
$$(".links a").forEach((a) => a.addEventListener("click", () => $(".nav").classList.remove("open")));
if (sessionStorage.getItem("tca.announce") === "off") $("#announce").hidden = true;
$(".announce-x").addEventListener("click", () => { $("#announce").hidden = true; sessionStorage.setItem("tca.announce", "off"); });
const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) { x.target.classList.add("in"); io.unobserve(x.target); } }), { rootMargin: "0px 0px -8% 0px" });
$$(".reveal").forEach((el) => io.observe(el));

// ---------- animated numbers ----------
function countUp(el, to, { suffix = "" } = {}) {
  if (!el || to == null || !Number.isFinite(Number(to))) return;
  const from = Number(el.dataset.v || 0);
  el.dataset.v = to;
  if (STILL || from === to) { el.textContent = fmt(to) + suffix; return; }
  const t0 = performance.now(), dur = from ? 600 : 1100;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(Math.round(from + (to - from) * e)) + suffix;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- stats ----------
let stats = null;
async function loadStats() {
  stats = await api("/api/stats");
  const pads = stats.backfill.launchpads;
  const pct = pads.length ? pads.reduce((a, x) => a + x.progress, 0) / pads.length : 0;
  $("#t-pads").textContent = fmt(pads.length);
  renderScope(); renderFootPads(pads);
  $("#t-tokens").textContent = fmt(stats.tokens);
  countUp($("#t-official"), stats.official.issuer + stats.official.creatorVerified);
  const fresh = stats.live.at && Date.now() - stats.live.at < 60_000;
  $("#announce-text").textContent = !fresh ? "Reconnecting to Robinhood Chain…"
    : stats.backfill.done ? `Live · block ${fmt(stats.live.head)} · ${fmt(stats.tokens)} contracts indexed`
      : `Live · reading launch history: ${pct.toFixed(0)}% · ${fmt(stats.labelled)} contracts labelled so far`;
}

// what one wallet scan reads (real counts from the index)
function renderScope() {
  const off = stats.official.issuer + stats.official.creatorVerified, sc = stats.scope || {};
  if (sc.copies == null) return;
  const total = off + sc.copies + sc.launches7d, max = Math.max(off, sc.copies, sc.launches7d) || 1;
  countUp($("#sc-off"), off); countUp($("#sc-copies"), sc.copies); countUp($("#sc-7d"), sc.launches7d); countUp($("#sc-total"), total);
  for (const [id, v] of [["sc-off-b", off], ["sc-copies-b", sc.copies], ["sc-7d-b", sc.launches7d]]) $("#" + id).style.setProperty("--w", `${Math.max(2, (v / max) * 100)}%`);
}
// footer: every launchpad the index reads, busiest first
function renderFootPads(pads) {
  const l = pads.filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  if (!l.length) return;
  $("#foot-pads").innerHTML = l.slice(0, 14).map((p) => `<li><span>${esc(p.name)}</span><b>${fmt(p.tokens)}</b></li>`).join("")
    + (l.length > 14 ? `<li class="more"><span>+${l.length - 14} more</span><b>${fmt(l.slice(14).reduce((a, p) => a + p.tokens, 0))}</b></li>` : "");
}

// ---------- activity: launches per minute, last hour ----------
let activity = null, actHover = -1;
async function loadActivity() {
  activity = await api("/api/activity");
  const a = activity;
  countUp($("#p-launch"), a.launches24h);
  $("#p-launch-s").textContent = `${fmt(a.launches1h)} in the last hour`;
  countUp($("#p-copies"), a.copies24h);
  $("#p-copies-s").textContent = a.launches24h ? `${Math.round((a.copies24h / a.launches24h) * 100)}% of launches` : "—";
  countUp($("#a-1h"), a.launches1h);
  $("#a-copies").textContent = a.launches1h ? `${Math.round((a.copies1h / a.launches1h) * 100)}%` : "—";
  const last10 = a.minutes.slice(-10).reduce((s, m) => s + m.launches, 0) / 10;
  $("#a-rate").textContent = last10.toFixed(1);
  drawActivity();
}
function drawActivity(grow = 1) {
  const c = $("#act"); if (!c || !activity) return;
  const r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  if (!r.width) return;
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  const x = c.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, r.width, r.height);
  const ms = activity.minutes, max = Math.max(4, ...ms.map((m) => m.launches));
  const gap = 3, bw = (r.width - gap * (ms.length - 1)) / ms.length, H = r.height - 18;
  x.strokeStyle = "#1c2419"; x.lineWidth = 1;
  for (const f of [0.5, 1]) { const y = Math.round(H - H * f) + 0.5; x.beginPath(); x.moveTo(0, y); x.lineTo(r.width, y); x.stroke(); }
  ms.forEach((m, i) => {
    const px = i * (bw + gap), hAll = (m.launches / max) * H * grow, hCopy = (m.copies / max) * H * grow;
    x.globalAlpha = actHover === -1 || actHover === i ? 1 : 0.45;
    x.fillStyle = "#4ade80"; x.fillRect(px, H - hAll, bw, hAll - hCopy);
    x.fillStyle = "#e879f9"; x.fillRect(px, H - hCopy, bw, hCopy);
  });
  x.globalAlpha = 1; x.fillStyle = "#808a79"; x.font = "12px 'Share Tech Mono', monospace";
  x.fillText("60 min ago", 0, r.height - 3);
  const nowT = "now"; x.fillText(nowT, r.width - x.measureText(nowT).width, r.height - 3);
}
(() => {
  const c = $("#act"), tip = $("#act-tip");
  let grown = false;
  new IntersectionObserver(([e]) => {
    if (!e.isIntersecting || grown || !activity) return;
    grown = true;
    if (STILL) return drawActivity();
    const t0 = performance.now();
    const step = (now) => { const k = Math.min(1, (now - t0) / 700); drawActivity(1 - Math.pow(1 - k, 3)); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }, { threshold: 0.3 }).observe(c);
  c.addEventListener("pointermove", (e) => {
    if (!activity) return;
    const r = c.getBoundingClientRect(), i = Math.max(0, Math.min(59, Math.floor(((e.clientX - r.left) / r.width) * 60)));
    if (i !== actHover) { actHover = i; drawActivity(); }
    const m = activity.minutes[i], minsAgo = 59 - i;
    tip.hidden = false;
    tip.innerHTML = `<b>${minsAgo ? `${minsAgo} min ago` : "this minute"}</b><span>${m.launches} launch${m.launches === 1 ? "" : "es"} · ${m.copies} reused a ticker</span>`;
    tip.style.left = `${Math.min(r.width - 170, Math.max(0, e.clientX - r.left - 85))}px`;
  });
  c.addEventListener("pointerleave", () => { actHover = -1; tip.hidden = true; drawActivity(); });
  new ResizeObserver(() => drawActivity()).observe(c);
})();

// ---------- ticker tape ----------
let tapeAt = 0;
function renderTape(force) {
  if (!force && Date.now() - tapeAt < 30_000) return;
  tapeAt = Date.now();
  const items = feed.slice(0, 24);
  if (!items.length) return;
  const html = items.map((t) => {
    const s = STATUS[t.label] || STATUS.unknown;
    const note = t.label === "official" ? "official" : t.label === "same_ticker" || t.label === "lookalike" ? "not the official one" : t.sameTicker ? `${t.sameTicker} share this ticker` : "new ticker";
    return `<button class="tape-item" type="button" data-q="${esc(t.address)}">${avatar(t, 18)}<b>$${esc(t.symbol)}</b><span>${esc(note)}</span><span class="p">${esc(t.launchpadName || "")} · ${ago(t.ts)}</span></button>`;
  }).join("");
  $("#tape").innerHTML = html + `<span class="tape-dup" aria-hidden="true" inert>${html}</span>`;
}
const tapeDot = (t) => t.label === "official" ? "g" : t.label === "same_ticker" || t.label === "lookalike" ? "m" : t.sameTicker ? "c" : "s";
$("#tape").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) runSearch(b.dataset.q); });

// ---------- hero lattice + log ----------
const eye = makeEye($(".hero-vis"));
// the logo's pupil follows the pointer too (at most 1.4 units of its 24-unit box)
addEventListener("pointermove", (e) => {
  for (const m of $$(".brand .mark")) {
    const r = m.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / 300) * 1.4 * (r.width / 24);
    m.style.setProperty("--px", `${(dx / d) * k}px`); m.style.setProperty("--py", `${(dy / d) * k * 0.7}px`);
  }
}, { passive: true });
$("#q").addEventListener("input", (e) => eye.lookAt(e.target));
$("#q").addEventListener("focus", (e) => eye.lookAt(e.target));
function logLine(t) {
  const li = document.createElement("li");
  const s = STATUS[t.label] || STATUS.unknown;
  li.innerHTML = `<i class="dot ${s.dot}"></i><span class="t">$${esc(t.symbol)}</span><span class="p">${esc(t.launchpadName || "")}</span><span class="p">${short(t.address)}</span><span class="l">${t.sameTicker ? `${t.sameTicker} same ticker` : ""}</span>`;
  const log = $("#log");
  log.prepend(li);
  while (log.children.length > 6) log.lastChild.remove();
}

// ---------- live feed ----------
let feed = [], maxBlock = 0, filter = "all", feedLimit = 12;
const open = new Set(), lite = new Map(), liteErr = new Set();
const matches = (t) => filter === "all" || (filter === "official" ? t.label === "official" : t.sameTicker > 0 || t.label === "same_ticker" || t.label === "lookalike");
const statusCell = (t) => t.stockTickerOnly ? `<span class="pill p-a"><i class="dot a"></i>Stock's ticker · other token</span>`
  : t.label === "unverified" && t.sameTicker ? `<span class="pill"><i class="dot c"></i>${t.sameTicker} share ticker</span>` : pill(t.label);
function row(t, isNew) {
  const isOpen = open.has(t.address);
  return `<a class="tr${isNew ? " new" : ""}${isOpen ? " open" : ""}" role="row" href="/?q=${t.address}" data-row="${t.address}" aria-expanded="${isOpen}">
    <span class="tk" role="cell"><svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>${avatar(t, 26)}<b>$${esc(t.symbol)}</b><span>${esc(t.name)}</span></span>
    <span class="ca" role="cell">${esc(t.address)}</span>
    <span class="pad" role="cell">${esc(t.launchpadName)}</span>
    <span class="age" role="cell" data-ts="${t.ts || ""}">${ago(t.ts)}</span>
    <span role="cell" class="st-cell">${statusCell(t)}${t.first ? `<em class="tag-first">First deployed</em>` : ""}${t.creatorLaunches >= 20 ? `<em class="tag-serial" title="The wallet that launched it made ${t.creatorLaunches >= 1000 ? "1000+" : t.creatorLaunches} tokens">Serial launcher ×${t.creatorLaunches >= 1000 ? "1000+" : t.creatorLaunches}</em>` : ""}</span></a>${isOpen ? `<div class="tr-more" data-more="${t.address}">${moreBody(t)}</div>` : ""}`;
}
function moreBody(t) {
  const m = lite.get(t.address);
  const metric = (k, v) => `<div><span class="k">${k}</span><b>${v}</b></div>`;
  const body = m === undefined && liteErr.has(t.address) ? `<p class="mkt-load">Market data unavailable right now. Close and reopen the row to retry.</p>`
    : m === undefined ? `<p class="mkt-load"><span class="spin"></span>Reading pools and 24h trades…</p>`
    : m === null ? `<p class="mkt-load">Market data unavailable right now. Close and reopen the row to retry.</p>`
      : `<div class="mini">${metric("Liquidity", m.poolsFound === 0 ? "No DEX pool" : m.liquidityUsd == null ? "Unpriced" : usd(m.liquidityUsd))}${metric("Price", usd(m.priceUsd))}${metric("24h trades", fmt(m.swaps24h))}${metric("24h volume", usd(m.volume24hUsd))}</div>`;
  return `${body}<div class="tr-actions">
    <button class="btn btn-orange btn-sm" type="button" data-go="${esc(t.address)}">Full check</button>
    ${t.sameTicker ? `<button class="btn btn-ghost btn-sm" type="button" data-go="${esc(t.symbol)}">All ${t.sameTicker + 1} $${esc(t.symbol)}</button>` : ""}
    ${starBtn(t)}
    <button class="icon-btn" type="button" data-copy="${esc(t.address)}" aria-label="Copy address">${ICON.copy}</button>
    <a class="icon-btn" href="${EXPLORER}/address/${esc(t.address)}" target="_blank" rel="noopener" aria-label="Open in explorer">${ICON.ext}</a>
  </div>`;
}
function renderFeed(newOnes = new Set()) {
  const all = feed.filter(matches), list = all.slice(0, feedLimit);
  $$("#feed .tr:not(.th), #feed .tr-more").forEach((r) => r.remove());
  $("#feed").insertAdjacentHTML("beforeend", list.map((t) => row(t, newOnes.has(t.address))).join(""));
  $("#feed-empty").hidden = list.length > 0;
  $("#feed-more").hidden = all.length <= feedLimit;
  $("#feed-count").textContent = all.length ? `Showing ${list.length} of ${all.length} recent launches` : "";
}
function toggleRow(addr) {
  if (open.has(addr)) open.delete(addr); else open.add(addr);
  renderFeed();
  if (open.has(addr) && !lite.has(addr)) {
    liteErr.delete(addr);
    api(`/api/market/${addr}?lite=1`).then((m) => lite.set(addr, m)).catch(() => liteErr.add(addr)).finally(() => {
      const el = $(`[data-more="${addr}"]`); const t = feed.find((x) => x.address === addr);
      if (el && t) el.innerHTML = moreBody(t);
    });
  }
}
$("#feed-more").addEventListener("click", () => { feedLimit += 12; renderFeed(); });
setInterval(() => { $$("[data-ts]").forEach((el) => { if (el.dataset.ts) el.textContent = ago(Number(el.dataset.ts)); }); }, 30_000);
async function loadFeed() {
  const fresh = await api(`/api/recent?limit=60${maxBlock ? `&after=${maxBlock}` : ""}`);
  ingestLaunches(fresh);
}
// fresh: newest first
function ingestLaunches(fresh) {
  if (!fresh.length) return;
  const first = !maxBlock;
  maxBlock = Math.max(maxBlock, ...fresh.map((t) => t.block || 0));
  const known = new Set(feed.map((t) => t.address));
  const added = fresh.filter((t) => !known.has(t.address));
  feed = [...added, ...feed].slice(0, 200);
  if (first) { eye.seed(fresh); fresh.slice(0, 6).reverse().forEach(logLine); }
  else for (const t of added.slice().reverse()) { eye.launch(t); logLine(t); }
  renderFeed(first ? new Set() : new Set(added.map((t) => t.address)));
  renderTape(first);
}
$$("#live .seg button").forEach((b) => b.addEventListener("click", () => {
  $$("#live .seg button").forEach((x) => x.setAttribute("aria-selected", x === b));
  filter = b.dataset.f; renderFeed();
}));
$("#feed").addEventListener("click", (e) => {
  if (e.target.closest(".tr-more")) { const g = e.target.closest("[data-go]"); if (g) runSearch(g.dataset.go); return; }
  const r = e.target.closest("[data-row]"); if (r) { e.preventDefault(); toggleRow(r.dataset.row); }
});

// ---------- most copied ----------
// launchpad segments: distinct lightness steps (all ≥ 3:1 on the background), never the copy colour
const PAD_COLORS = ["#4ade80", "#e5e7eb", "#38bdf8", "#a3a3a3", "#bbf7d0", "#737373"];
let hours = 24, barsSeq = 0;
async function loadBars() {
  const seq = ++barsSeq;
  const list = await api(`/api/collisions?hours=${hours}&limit=12`);
  if (seq !== barsSeq) return;
  const max = Math.max(1, ...list.map((c) => c.contracts));
  // one colour per launchpad, in order of how many copies each produced in this window
  const totals = new Map();
  for (const c of list) for (const p of c.launchpads || []) totals.set(p.id, { name: p.name, n: (totals.get(p.id)?.n || 0) + p.n });
  const order = [...totals].sort((a, b) => b[1].n - a[1].n).map(([id]) => id);
  const colorOf = (id) => { const i = order.indexOf(id); return i >= 0 && i < PAD_COLORS.length ? PAD_COLORS[i] : "#3a4048"; };
  $("#pad-legend").innerHTML = order.slice(0, PAD_COLORS.length).map((id) => `<span><i class="sq" style="background:${colorOf(id)}"></i>${esc(totals.get(id).name)} <b>${totals.get(id).n}</b></span>`).join("")
    + (order.length > PAD_COLORS.length ? `<span><i class="sq" style="background:#3a4048"></i>others</span>` : "");
  $("#bars").innerHTML = list.map((c, i) => `<button class="bar" type="button" data-q="${esc(c.ticker)}" style="--d:${i * 40}ms">
    <span class="rank">${String(i + 1).padStart(2, "0")}</span><b>$${esc(c.ticker)}</b>
    <span class="track"><span class="fill" style="width:${(c.contracts / max) * 100}%">${(c.launchpads || []).map((p) => `<span class="seg-part" style="flex:${p.n};background:${colorOf(p.id)}" title="${esc(p.name)}: ${p.n}"></span>`).join("")}</span></span>
    <span class="n">${c.contracts} contracts · ${c.official ? `<i class="dot g"></i> official exists` : "no official"}</span></button>`).join("")
    || `<p class="empty">No ticker was launched twice in this window yet.</p>`;
  if (!chipsDone) chips(list);
}
$$("#copied .seg button").forEach((b) => b.addEventListener("click", () => {
  $$("#copied .seg button").forEach((x) => x.setAttribute("aria-selected", x === b));
  hours = Number(b.dataset.h); loadBars().catch(() => {});
}));
$("#bars").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) runSearch(b.dataset.q); });

let chipsDone = false;
function chips(collisions) {
  chipsDone = true;
  const clean = collisions.filter((c) => /^[A-Z][A-Z0-9]{1,9}$/.test(c.ticker) && !/(JESUS|ALLAH|NIGG|PENIS|PNIS|SEX|PORN|HITLER|NAZI|FUCK|SHIT|CUM)/.test(c.ticker));
  const picks = [{ q: "TSLA", dot: "g" }, ...clean.slice(0, 3).map((c) => ({ q: c.ticker, dot: "m" }))];
  const copy = feed.find((t) => t.label === "same_ticker" || t.label === "lookalike");
  if (copy) picks.push({ q: copy.address, label: `${short(copy.address)}`, dot: "m" });
  $("#chips").innerHTML = `<span class="chips-k">_TRY</span>` + picks.map((p) => `<button class="chip" type="button" data-q="${esc(p.q)}"><i class="dot ${p.dot}"></i>${esc(p.label || "$" + p.q)}</button>`).join("");
}
$("#chips").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) { $("#q").value = b.dataset.q; runSearch(b.dataset.q); } });

// ---------- typeahead: tickers as you type, with logos, copy counts and the official contract ----------
const sug = $("#suggest");
let sugItems = [], sugI = -1, sugSeq = 0, sugTimer;
function renderSuggest() {
  if (!sugItems.length) { sug.hidden = true; $("#q").setAttribute("aria-expanded", "false"); return; }
  sug.innerHTML = sugItems.map((x, i) => `<li role="option" id="sug-${i}" aria-selected="${i === sugI}" data-q="${esc(x.official ? x.address : x.ticker)}">
    ${avatar({ address: x.address, label: x.official ? "official" : x.contracts > 1 ? "unverified" : "" }, 28)}
    <span class="s-t"><b>$${esc(x.symbol)}</b><span>${esc(x.name)}</span></span>
    <span class="s-n">${x.official ? '<span class="pill"><i class="dot g"></i>Official</span>' : x.contracts > 1 ? `<span class="pill bad"><i class="dot m"></i>${fmt(x.contracts)} contracts</span>` : '<span class="pill"><i class="dot s"></i>1 contract</span>'}</span></li>`).join("");
  sug.hidden = false; $("#q").setAttribute("aria-expanded", "true");
  $("#q").setAttribute("aria-activedescendant", sugI >= 0 ? `sug-${sugI}` : "");
}
$("#q").addEventListener("input", () => {
  clearTimeout(sugTimer);
  const v = $("#q").value.trim();
  if (v.replace(/^\$/, "").length < 2 || ADDR.test(v) || /^0x/i.test(v)) { sugItems = []; renderSuggest(); return; }
  sugTimer = setTimeout(async () => {
    const seq = ++sugSeq;
    try { const l = await api(`/api/suggest?q=${encodeURIComponent(v)}`); if (seq === sugSeq) { sugItems = l; sugI = -1; renderSuggest(); } } catch { /* keep typing */ }
  }, 120);
});
$("#q").addEventListener("keydown", (e) => {
  if (sug.hidden) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sugI = (sugI + (e.key === "ArrowDown" ? 1 : -1) + sugItems.length) % sugItems.length; renderSuggest(); }
  else if (e.key === "Enter" && sugI >= 0) { e.preventDefault(); const x = sugItems[sugI]; sugItems = []; renderSuggest(); runSearch(x.official ? x.address : x.ticker); }
  else if (e.key === "Escape") { sugItems = []; renderSuggest(); }
});
sug.addEventListener("mousedown", (e) => { const li = e.target.closest("[data-q]"); if (!li) return; e.preventDefault(); sugItems = []; renderSuggest(); runSearch(li.dataset.q); });
$("#q").addEventListener("blur", () => setTimeout(() => { sugItems = []; renderSuggest(); }, 120));

// ---------- search with visible steps ----------
let searchSeq = 0;
async function runSearch(q) {
  q = String(q || "").trim();
  if (!q) return;
  sugItems = []; renderSuggest();
  const seq = ++searchSeq;
  $("#q").value = q;
  const sec = $("#verdict-sec"), box = $("#verdict");
  sec.hidden = false;
  const isAddr = ADDR.test(q);
  const steps = isAddr
    ? ["Reading the contract", "Normalising its ticker", "Matching the official registry", "Counting contracts with the same ticker"]
    : ["Normalising the ticker", "Matching the official registry", "Finding every contract that uses it"];
  box.innerHTML = `<ol class="steps-run">${steps.map((s) => `<li><span class="spin"></span>${s}</li>`).join("")}</ol>`;
  sec.scrollIntoView({ behavior: STILL ? "auto" : "smooth", block: "start" });
  history.replaceState(null, "", `?q=${encodeURIComponent(q)}#check`);
  const req = api(`/api/search?q=${encodeURIComponent(q)}`);
  eye.scan(q);
  const lis = $$(".steps-run li", box);
  for (const li of lis) {
    if (!STILL) await sleep(45);
    if (seq !== searchSeq) return;
    li.classList.add("done"); li.firstElementChild.outerHTML = `<svg class="tick" viewBox="0 0 24 24">${ICON.check.replace(/<\/?svg[^>]*>/g, "")}</svg>`;
  }
  let r;
  try { r = await req; } catch (e) { if (seq === searchSeq) { box.innerHTML = `<p class="v-text">${esc(e.message)}</p>`; eye.fail(); } return; }
  if (seq !== searchSeq) return;
  if (r.type === "partial") {
    box.innerHTML = verdictPartial(r);
    eye.result({ label: "unknown", symbol: "", address: r.prefix, others: 0 });
    return;
  }
  box.innerHTML = r.type === "address" ? verdictAddress(r.result) : verdictSymbol(r.result);
  const main = r.type === "address" ? r.result : r.result.official ? { ...r.result.official, label: "official" } : null;
  const label = r.type === "address" ? r.result.label : r.result.official ? "official" : r.result.officialForSimilarTicker ? "lookalike" : "unverified";
  // verdict first, then what to do with it: stamp → red flags → copy official / share
  const anchor = $(".flags", box) || $(".v-head", box);
  if (anchor) anchor.insertAdjacentHTML("afterend", verdictActions(q, main, label, r) + freshLine());
  else box.insertAdjacentHTML("afterbegin", verdictActions(q, main, label, r));
  box.dataset.noflags = label === "official" || r.type !== "address" ? "1" : "";
  fillFresh(box);
  box._flags = new Map([["start", JSON.parse($(".flags", box)?.dataset.start || "[]")]]);
  remember(q, label);
  { const x = r.type === "address" ? r.result : (r.result.official || r.result.others?.[0] || {}); eye.result({ label: r.result.stockTickerOnly ? "stock" : label, symbol: x.symbol || q.replace(/^\$/, ""), address: x.address || "", others: r.result.sameTicker || 0 }); }
  hydrateMarket(box, seq);
  { const auto = $("[data-compare][data-auto]", box); if (auto) compareMarkets(auto); }
  hydrateDev(box, seq);
  hydrateContract(box, seq);
  hydrateLarp(box, seq);
}

// ---------- claims check (LARP): facts with sources, never a verdict on people ----------
function larpPanel(r) {
  const head = r.warn ? `<p class="ct-sum warn">${esc(r.summary)}</p>` : `<p class="ct-sum ok">${esc(r.summary)}</p>`;
  const link = (f) => !f.link ? "" : f.link.startsWith("/") ? ` <a href="${esc(f.link)}">Open ↗</a>` : ` <a href="${esc(f.link)}" target="_blank" rel="noopener nofollow">Source ↗</a>`;
  return `${head}<ul class="ct">${r.facts.map((f) => `<li class="${f.status}"><span class="ct-i" aria-hidden="true">${CT_ICON[f.status]}</span><div><b>${esc(f.title)}</b><p>${esc(f.why)}${link(f)}</p></div></li>`).join("")}</ul>
    <p class="small">Checked ${new Date(r.at).toLocaleTimeString()}. These are facts about the token's own claims, not a judgement of the people behind it.</p>`;
}
async function hydrateLarp(root, seq) {
  await Promise.all($$("[data-larp]", root).map(async (el) => {
    try { const r = await api(`/api/larp/${el.dataset.larp}`); if (seq === searchSeq) { el.innerHTML = larpPanel(r); setFlags(root, seq, "larp", r.facts.filter((f) => f.status === "warn").map((f) => f.title)); } }
    catch { if (seq === searchSeq) el.innerHTML = `<p class="small">Claims check unavailable right now.</p>`; }
  }));
}

// ---------- contract checks: each check with its reason ----------
const CT_ICON = { ok: "✓", warn: "!", bad: "✕", info: "i" };
function ctPanel(r) {
  const head = r.bad ? `<p class="ct-sum bad">${r.bad} problem${r.bad > 1 ? "s" : ""}${r.warn ? `, ${r.warn} to review` : ""}</p>` : r.warn ? `<p class="ct-sum warn">${r.warn} thing${r.warn > 1 ? "s" : ""} to review</p>` : `<p class="ct-sum ok">No problems found in the code</p>`;
  return `${head}<ul class="ct">${r.checks.map((c) => `<li class="${c.status}"><span class="ct-i" aria-hidden="true">${CT_ICON[c.status]}</span><div><b>${esc(c.title)}</b><p>${esc(c.why)}</p></div></li>`).join("")}</ul>
    <p class="small">Checks describe the code, not the people behind it. Clean code doesn't make a token safe to buy.</p>`;
}
async function hydrateContract(root, seq) {
  await Promise.all($$("[data-ct]", root).map(async (el) => {
    try { const r = await api(`/api/contract/${el.dataset.ct}`); if (seq === searchSeq) { el.innerHTML = ctPanel(r); setFlags(root, seq, "code", r.checks.filter((c) => c.status === "bad" || c.status === "warn").map((c) => c.title)); } }
    catch { if (seq === searchSeq) el.innerHTML = `<p class="small">Contract checks unavailable right now.</p>`; }
  }));
}

// ---------- launcher ("deployer") history ----------
const KIND = { wallet: "Wallet", "delegated-wallet": "Smart wallet (EIP-7702)", contract: "Contract" };
function devPanel(p, compact) {
  const pctTone = p.reusedTicker.pct >= 50 ? "bad" : p.reusedTicker.pct >= 20 ? "mid" : "ok";
  return `<div class="dev">
    <div class="dev-top">${addrBlock(p.address)}${p.account ? `<span class="tag">${esc(KIND[p.account.kind] || p.account.kind)}${p.account.transactions != null ? ` · ${fmt(p.account.transactions)} txs` : ""}</span>` : ""}</div>
    <div class="dev-stats">
      <div><b>${fmt(p.launches)}</b><span>tokens launched</span></div>
      <div><b>${fmt(p.launches24h)}</b><span>in the last 24h</span></div>
      <div class="${pctTone}"><b>${p.reusedTicker.pct == null ? "—" : p.reusedTicker.pct + "%"}</b><span>reused a ticker${p.reusedTicker.measured < p.launches ? ` (newest ${fmt(p.reusedTicker.measured)})` : ""}</span></div>
      <div><b>${fmt(p.official)}</b><span>official contracts</span></div>
    </div>
    ${p.note ? `<p class="small dev-note">${ICON.alert} ${esc(p.note)}</p>` : ""}
    <p class="small">${p.first ? `Active ${when(p.first)} → ${when(p.last)}` : ""}${p.launchpads.length ? ` · ${p.launchpads.slice(0, 4).map((x) => `${esc(x.name)} ${fmt(x.n)}`).join(" · ")}` : ""}</p>
    ${p.recent.length ? `<div class="table dev-recent">${p.recent.slice(0, compact ? 5 : 20).map((o) => row({ ...o, sameTicker: o.sameTicker })).join("")}</div>` : ""}
    ${compact ? `<p><a class="btn btn-ghost btn-sm" href="/?dev=${esc(p.address)}#check" data-dev-go="${esc(p.address)}">Everything this address launched</a></p>` : ""}
  </div>`;
}
async function hydrateDev(root, seq) {
  for (const el of $$("[data-dev]", root)) {
    try {
      const p = await api(`/api/deployer/${el.dataset.dev}?by=token`);
      if (seq !== searchSeq) return;
      el.innerHTML = devPanel(p, true);
      // over 50 launches the address is almost always a launchpad's shared launcher or a bot relay, not this token's own team:
      // its history is shown in the panel, but it does not count against this token
      const own = p.launches <= 50;
      setFlags(root, seq, "dev", [own && p.launches >= 20 && `Its launcher made ${fmt(p.launches)} tokens`, own && p.launches >= 5 && p.reusedTicker.pct >= 50 && `${p.reusedTicker.pct}% of that launcher's tokens reused a ticker someone else had`]);
    } catch { if (seq === searchSeq) el.innerHTML = `<p class="small">Launcher unknown for this contract.</p>`; }
  }
}
async function showDev(addr) {
  const seq = ++searchSeq, sec = $("#verdict-sec"), box = $("#verdict");
  sec.hidden = false;
  box.innerHTML = `<ol class="steps-run"><li><span class="spin"></span>Reading everything ${short(addr)} launched</li></ol>`;
  sec.scrollIntoView({ behavior: STILL ? "auto" : "smooth", block: "start" });
  history.replaceState(null, "", `?dev=${addr}#check`);
  try {
    const p = await api(`/api/deployer/${addr}`);
    if (seq !== searchSeq) return;
    box.innerHTML = `<div class="v-head"><span class="stamp unv">Launcher</span><div><p class="v-title">${short(p.address)} launched ${fmt(p.launches)} token${p.launches === 1 ? "" : "s"}</p>
      <p class="v-text">Facts from the index: what this address launched, and how often the ticker was already taken. This describes contracts, not the people behind them.</p></div></div>${devPanel(p, false)}`;
  } catch (e) { if (seq === searchSeq) box.innerHTML = `<p class="v-text">${esc(e.message)}</p>`; }
}

function verdictActions(q, main, label, r) {
  const url = `${location.origin}/?q=${encodeURIComponent(q)}`;
  const sym = main?.symbol || r.result?.key || q;
  const tick = String(r.result?.key || r.result?.official?.symbol || main?.symbol || sym).replace(/^\$/, "").slice(0, 32);
  // a symbol search for a lookalike ticker ("TSLA2") has no exact official, only the one it imitates
  const realOff = r.result?.official || r.result?.officialForSimilarTicker || null;
  const isAddr = /^0x[0-9a-fA-F]{40}$/.test(q);
  const line = label === "official" ? `The official $${sym} on Robinhood Chain is ${main.address}`
    : label === "same_ticker" || label === "lookalike" ? (isAddr ? `${short(q)} is NOT the official $${realOff?.symbol || sym}` : `$${sym} is a lookalike of $${realOff?.symbol || sym}`) + (realOff ? `. Official: ${realOff.address}` : "")
      : `No official $${sym} proven yet on Robinhood Chain: check before you buy`;
  const x = `https://x.com/intent/post?text=${encodeURIComponent(line)}&url=${encodeURIComponent(url)}`;
  const off = label === "official" ? main?.address : realOff?.address;
  const links = main?.address ? outLinks(main.address) : r.type === "address" ? outLinks(r.result.address) : "";
  return `<div class="v-actions">
    ${off ? `<button class="btn btn-orange btn-sm copy-official" type="button" data-copy="${esc(off)}">Copy official CA</button>` : ""}
    ${main?.address ? starBtn({ address: main.address, symbol: main.symbol, label }) : ""}
    <button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(url)}">Copy link</button>
    <a class="btn btn-ghost btn-sm" href="${esc(x)}" target="_blank" rel="noopener">Share on X</a>
    ${links}
  </div>
  <div class="alert-row"><span class="mono-label">Alerts for $${esc(tick)}</span>
    <a class="chip" href="${esc(`/feed/${encodeURIComponent(tick)}.rss`)}" target="_blank" rel="noopener">RSS feed</a>
  </div>`;
}
// chart and chatter for a contract: DexScreener and GeckoTerminal both list Robinhood Chain as "robinhood"
function outLinks(a) {
  const L = [["DexScreener", `https://dexscreener.com/robinhood/${a}`], ["GeckoTerminal", `https://www.geckoterminal.com/robinhood/tokens/${a}`],
    ["Explorer", `${EXPLORER}/token/${a}`], ["X search", `https://x.com/search?q=${a}&f=live`]];
  return `<span class="out-links">${L.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${n} ↗</a>`).join("")}</span>`;
}

// ---------- market & safety (measured on demand, cached ~10 min on the server) ----------
const usd = (n) => n == null ? "—" : n === 0 ? "$0" : n < 0.01 ? "$" + Number(n).toPrecision(3) : "$" + Number(n).toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 });
const pct = (n) => (n == null ? "—" : `${Number(n).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`);
function transferText(t) {
  if (!t || !t.ran) return { text: t?.reason ? "Not simulated" : "—", warn: false };
  const leg = (l, where) => !l ? null : !l.ok ? `Transfer ${where} reverts` : l.receivedPct != null && l.receivedPct < 99.5 ? `${where === "to a wallet" ? "Wallet" : "Pool"} receives ${pct(l.receivedPct)} (${pct(100 - l.receivedPct)} taken)` : null;
  const issues = [leg(t.toWallet, "to a wallet"), leg(t.toPool, "into the pool")].filter(Boolean);
  // red only for a revert or a cut above 10%; a small transfer fee is shown as a plain fact
  const bad = [t.toWallet, t.toPool].some((l) => l && (!l.ok || (l.receivedPct != null && l.receivedPct < 90)));
  const via = t.from === "pool" ? " (simulated from the pool: no wallet holds this token yet)" : "";
  if (issues.length) return { text: issues.join(" · ") + via, warn: bad };
  return { text: t.toPool ? "A transfer to a wallet and into the pool both arrive in full" : "A transfer to a wallet arrives in full" + (via || " (no funded pool to test a sell into)"), warn: false };
}
function mktPanel(m) {
  const tt = transferText(m.transfer);
  const s = m.socials || {};
  const soc = [s.x && `<a href="https://x.com/${esc(s.x)}" target="_blank" rel="noopener nofollow">@${esc(s.x)}</a>`,
    s.website && /^https?:\/\//.test(s.website) && `<a href="${esc(s.website)}" target="_blank" rel="noopener nofollow">${esc(s.website.replace(/^https?:\/\//, ""))}</a>`,
    s.telegram && `<a href="https://t.me/${esc(s.telegram)}" target="_blank" rel="noopener nofollow">t.me/${esc(s.telegram)}</a>`].filter(Boolean);
  const hook = (m.pools || []).find((p) => p.hooks);
  const row = (k, v, warn) => `<dt>${k}</dt><dd${warn ? ' class="warn-text"' : ""}>${v}</dd>`;
  let h = `<dl class="kv">
    ${row("Price", usd(m.priceUsd))}
    ${row(m.issuer ? "DEX liquidity" : "Liquidity", !m.pools?.length ? "No DEX pool found" : m.liquidityUsd == null ? `Unpriced (paired with ${esc((m.unpricedQuotes || []).map((q) => q.startsWith("0x") ? short(q) : "$" + q).join(", ") || "another token")})` : usd(m.liquidityUsd) + (!m.issuer && !m.swaps24h && (m.holders ?? 0) <= 10 ? ' <span class="muted">· starting pool from the launchpad, no trades yet: nobody has put money in</span>' : ""), !m.issuer && m.pools?.length && m.liquidityUsd != null && m.liquidityUsd < 1000)}
    ${row("Market cap", usd(m.marketCapUsd))}
    ${row("24h trades", `${fmt(m.swaps24h)}${m.capped ? "+" : ""} · ${usd(m.volume24hUsd)} volume`)}
    ${m.issuer ? row("Holders", '<span class="muted">Issuer token: holders and transfer test not measured</span>') : row("Holders", m.holders == null ? "—" : fmt(m.holders) + (m.holdersCapped ? "+" : ""))}
    ${m.issuer ? "" : `${row("Top 10 hold", pct(m.top10Pct) + (m.holdersCapped ? ' <span class="muted">(partial count)</span>' : ""), m.top10Pct > 50)}
    ${row("Creator holds", pct(m.creatorPct), m.creatorPct > 20)}
    ${row("Transfer test", esc(tt.text), tt.warn)}`}
    ${hook ? row("Pool hook", addrBlock(hook.hooks)) : ""}
    ${m.issuer ? "" : row("Socials it lists", soc.length ? soc.join(" · ") + ' <span class="muted">(self-declared, not proof)</span>' : "None in the launch data")}
  </dl>`;
  if (!m.issuer && m.launch) h += launchPanel(m.launch);
  if (m.issuer) h += `<p class="mkt-foot">Issued by the asset issuer. Most trading in issuer tokens happens off these DEX pools, so DEX liquidity understates it.</p>`;
  if (m.socialsBorrowedFrom?.length) h += `<div class="warn">${ICON.alert}<span>Lists @${esc(s.x)}, the X account of the official ${m.socialsBorrowedFrom.map((o) => "$" + esc(o.symbol)).join(", ")} contract.</span></div>`;
  h += `<p class="mkt-foot">Measured on-chain at block ${fmt(m.asOfBlock)}${m.stale ? ` · ${ago(m.measuredAt / 1000)} ago, re-measuring now` : m.cached ? " (cached)" : ""}.${m.issuer ? "" : " The transfer test is a simulation (eth_call) from a real holder; nothing is sent."}</p>`;
  return h;
}
// ---------- launch forensics: who got the supply in the first 30 seconds ----------
function launchPanel(L) {
  const row = (k, v, warn) => `<dt>${k}</dt><dd${warn ? ' class="warn-text"' : ""}>${v}</dd>`;
  const flags = [];
  if (L.creationTxBuyers > 0) flags.push(`${fmt(L.creationTxBuyers)} wallet${L.creationTxBuyers > 1 ? "s" : ""} besides the creator received ${pct(L.creationTxPct)} of the supply inside the transaction that created the token`);
  if (L.bundleTxs > 0) flags.push(`${fmt(L.bundleTxs)} transaction${L.bundleTxs > 1 ? "s" : ""} in the first 30s sent tokens to ${fmt(L.bundledBuyers)} wallets at once (${pct(L.bundledPct)})`);
  if (L.creatorReceivedPct > 0 && L.creatorSentPct >= 50) flags.push(`The creator has sent out ${pct(L.creatorSentPct)} of the ${pct(L.creatorReceivedPct)} it received`);
  if (L.freshChecked >= 3 && L.fresh / L.freshChecked >= 0.5) flags.push(`${L.fresh} of the ${L.freshChecked} biggest early buyers are near-new wallets (3 or fewer transactions ever)`);
  return `<p class="mono-label mkt-label">Launch · first 30 seconds</p>
  ${flags.length ? `<div class="warn">${ICON.alert}<span>${flags.map(esc).join(". ")}.</span></div>` : `<p class="ct-sum ok">No bundled buys, multi-wallet buys or creator selling found in the launch window</p>`}
  <dl class="kv">
    ${row("Early buyers", L.buyers ? `${fmt(L.buyers)} wallet${L.buyers > 1 ? "s" : ""} took ${pct(L.boughtPct)} · still hold ${pct(L.stillHeldPct)}` : "None in the first 30s", L.boughtPct > 25)}
    ${row("Creator's launch buy", L.devBuyPct ? pct(L.devBuyPct) : "None", L.devBuyPct > 10)}
    ${row("Creator sent out", L.creatorReceivedPct > 0 ? `${pct(L.creatorSentPct)} of what it received` : "Received none", L.creatorReceivedPct > 0 && L.creatorSentPct >= 50)}
    ${row("Same-tx bundle", L.creationTxBuyers ? `${fmt(L.creationTxBuyers)} wallets · ${pct(L.creationTxPct)}` : "None", L.creationTxBuyers > 0)}
    ${row("Multi-wallet buys", L.bundleTxs ? `${fmt(L.bundleTxs)} tx · ${fmt(L.bundledBuyers)} wallets · ${pct(L.bundledPct)}` : "None", L.bundleTxs > 0)}
    ${row("First-block buys", L.firstBlockBuyers ? `${fmt(L.firstBlockBuyers)} wallets · ${pct(L.firstBlockPct)}` : "None")}
    ${row("Fresh early wallets", L.freshChecked ? `${L.fresh} of ${L.freshChecked} checked` : "—", L.freshChecked >= 3 && L.fresh / L.freshChecked >= 0.5)}
  </dl>
  <p class="mkt-foot">Read from the token's transfer log from its launch block. Blocks here are ~0.1s apart, so the window is the first 300 blocks. Routers and the launchpad's own contracts are left out.</p>`;
}
function setFlags(root, seq, source, items) {
  if (seq !== searchSeq || root.dataset.noflags || !root._flags) return;
  root._flags.set(source, items.filter(Boolean));
  const all = [...root._flags.values()].flat();
  const box = $(".flags", root);
  if (!box || !all.length) return;
  box.hidden = false;
  box.innerHTML = `<p class="flags-h"><b>${all.length}</b> red flag${all.length > 1 ? "s" : ""} found <span class="muted">· details below</span></p><ul>${all.map((f) => `<li><span aria-hidden="true">✕</span>${esc(f)}</li>`).join("")}</ul>`;
}
function marketFlags(m) {
  if (m.issuer) return [];
  const f = [];
  if (!m.pools?.length) f.push("No DEX pool: you can't trade it on a DEX yet");
  else if (m.liquidityUsd != null && m.liquidityUsd < 1000) f.push(`Very little liquidity (${usd(m.liquidityUsd)})`);
  if (m.top10Pct > 50) f.push(`10 wallets hold ${pct(m.top10Pct)} of the supply`);
  if (m.creatorPct > 20) f.push(`The creator still holds ${pct(m.creatorPct)}`);
  const tt = transferText(m.transfer); if (tt.warn) f.push(`Transfer test: ${tt.text}`);
  const L = m.launch;
  if (L?.creationTxBuyers > 0) f.push(`${fmt(L.creationTxBuyers)} wallets got ${pct(L.creationTxPct)} of the supply in the same transaction that created it`);
  if (L?.bundleTxs > 0) f.push(`Bundled buys at launch: ${fmt(L.bundledBuyers)} wallets in ${fmt(L.bundleTxs)} transaction${L.bundleTxs > 1 ? "s" : ""}`);
  if (L?.creatorSentPct >= 90 && L?.devBuyPct > 0) f.push(`The creator already moved out ${pct(L.creatorSentPct)} of its launch buy`);
  return f;
}
function hydrateMarket(root, seq) {
  const mine = $("[data-mkt]", root);
  for (const el of $$("[data-mkt]", root)) {
    el.innerHTML = `<p class="mkt-load"><span class="spin"></span>Measuring pools, trades, holders and a test transfer…</p>`;
    api(`/api/market/${el.dataset.mkt}`).then((m) => { if (seq === searchSeq) { el.innerHTML = mktPanel(m); if (el === mine) setFlags(root, seq, "market", marketFlags(m)); } })
      .catch((e) => { if (seq === searchSeq) el.innerHTML = `<p class="mkt-load">${esc(e.message)}</p>`; });
  }
}
async function compareMarkets(btn) {
  const seq = searchSeq;
  const addrs = JSON.parse(btn.dataset.compare);
  const box = btn.closest(".others").querySelector(".cmp");
  btn.disabled = true;
  box.innerHTML = `<p class="mkt-load"><span class="spin"></span>Measuring ${addrs.length} contracts…</p>`;
  const rows = [];
  let next = 0;
  const worker = async () => {
    while (next < addrs.length && seq === searchSeq) {
      const a = addrs[next++];
      try { rows.push({ ...a, m: await api(`/api/market/${a.address}?lite=1`) }); } catch { rows.push({ ...a, m: null }); }
      if (seq === searchSeq) draw();
    }
  };
  const draw = () => {
    const sorted = rows.slice().sort((x, y) => (y.m?.volume24hUsd || 0) - (x.m?.volume24hUsd || 0) || (y.m?.swaps24h || 0) - (x.m?.swaps24h || 0) || (y.m?.liquidityUsd || 0) - (x.m?.liquidityUsd || 0));
    box.innerHTML = `<div class="cmp-table" role="table"><div class="cmp-row head" role="row"><span>Contract</span><span>Liquidity</span><span>24h trades</span><span>24h volume</span><span>Price</span></div>${sorted.map((r) => {
      return `<a class="cmp-row" role="row" href="?q=${esc(r.address)}" data-q="${esc(r.address)}"><span>${avatar(r, 20)}${short(r.address)} <span class="muted">${esc(r.launchpadName || "")}</span></span><span>${!r.m ? "—" : r.m.poolsFound === 0 ? '<span class="muted">No DEX pool</span>' : r.m.liquidityUsd == null ? '<span class="muted">Unpriced</span>' : usd(r.m.liquidityUsd)}</span><span>${r.m ? fmt(r.m.swaps24h) : "—"}</span><span>${r.m ? usd(r.m.volume24hUsd) : "—"}</span><span>${r.m ? usd(r.m.priceUsd) : "—"}</span></a>`;
    }).join("")}</div><p class="mkt-foot">${rows.length < addrs.length ? `Measured ${rows.length} of ${addrs.length}…` : `The ${addrs.length} newest contracts, most traded in the last 24h first.${rows.some((r) => r.m?.stale) ? " Some numbers are from an earlier measurement and are being refreshed." : ""} Trading volume doesn't make a contract official: copies trade too, and wash trading is cheap. Match the contract with the one the project posts on its own X.`}</p>`;
  };
  await Promise.all([worker(), worker(), worker()]);
  btn.disabled = false;
}
$("#search").addEventListener("submit", (e) => { e.preventDefault(); runSearch($("#q").value); });

function facts(t) {
  return `<dl class="kv">
    <dt>Ticker</dt><dd>$${esc(t.symbol)}</dd>
    <dt>Name</dt><dd>${esc(t.name || "—")}</dd>
    <dt>Contract</dt><dd>${addrBlock(t.address)}</dd>
    <dt>Launched on</dt><dd>${esc(t.launchpadName || "—")}</dd>
    <dt>Launched</dt><dd>${t.ts ? `${when(t.ts)} · ${ago(t.ts)} ago` : "—"}${t.tx ? ` <a class="icon-btn" href="${EXPLORER}/tx/${esc(t.tx)}" target="_blank" rel="noopener" aria-label="Launch transaction">${ICON.ext}</a>` : ""}</dd>
  </dl>`;
}
function verdictAddress(t) {
  const alw = t.addressLookalike ? `<div class="warn big">${ICON.alert}<span><b>This address is made to look like the official $${esc(t.addressLookalike.symbol)}.</b> It starts with <code>${esc(t.address.slice(0, 6))}</code> and ends with <code>${esc(t.address.slice(-4))}</code> like the real one, but the middle is different. Official: ${addrBlock(t.addressLookalike.address)}</span></div>` : "";
  if (t.label === "unknown" || t.label === "pending") {
    const why = t.label === "pending" ? "This contract was just launched and its ticker is still being read. Try again in a minute."
      : `This address has no readable ERC-20 ticker${stats && !stats.backfill.done ? ", and history is still being read" : ""}. It may not be a token at all.`;
    return `<div class="v-head"><span class="stamp ${t.addressLookalike ? "bad" : "unv"}">${t.addressLookalike ? "Fake address" : t.label === "pending" ? "Reading" : "Not a token"}</span><div><p class="v-title">${short(t.address)}</p>
      <p class="v-text">${why}</p></div></div>${alw}`;
  }
  const bad = t.label === "same_ticker" || t.label === "lookalike";
  const stock = bad && t.stockTickerOnly;
  const stamp = t.label === "official" ? `<span class="stamp official">Official</span>` : stock ? `<span class="stamp amb">Other token</span>` : bad ? `<span class="stamp bad">Not official</span>` : `<span class="stamp unv">Unverified</span>`;
  const title = t.label === "official" ? `This is the official $${esc(t.symbol)}`
    : stock ? `Not the ${esc(t.official.name || "")} stock token`
    : bad ? `This is not the official $${esc(t.official.symbol)}`
      : `No official $${esc(t.symbol)} yet`;
  const text = t.label === "official" ? `${t.official.tier === 0 ? "Listed in the issuer's own registry." : `Claimed by its creator wallet${t.official.x ? ` and confirmed by @${esc(t.official.x)}` : ""}${t.official.website ? ` and ${esc(t.official.website)}` : ""}.`} Official means real, not safe: it says nothing about price or risk.`
    : stock ? `It shares the ticker $${esc(t.official.symbol)} with the issuer's ${esc(t.official.name || "")} stock token but has a different name, so it is most likely a separate memecoin, not an imitation of the stock. No memecoin $${esc(t.symbol)} has been proven official: get the contract from the project's own X or website.`
    : bad ? (t.label === "lookalike" ? `Its ticker $${esc(t.symbol)} imitates $${esc(t.official.symbol)}.` : `It uses the same ticker as the official contract, but it is a different contract.`)
      : `Nobody has proven which $${esc(t.symbol)} is the real one. ${t.sameTicker ? `${t.sameTicker} other contract${t.sameTicker > 1 ? "s" : ""} use this ticker, so check the project's own channels before you buy.` : "No other contract uses this ticker so far."}`;
  const startFlags = [bad && !stock && `Not the official contract: the real $${t.official.symbol} is ${short(t.official.address)}`, t.addressLookalike && "Its address is made to look like an official one",
    t.bidiOverride && "Its ticker hides a right-to-left character", t.mixedScript && !t.bidiOverride && "Its ticker mixes in letters from other alphabets"].filter(Boolean);
  let h = `<div class="v-head">${avatar(t, 72)}${stamp}<div><p class="v-title">${title}</p><p class="v-text">${text}</p></div></div>`;
  if (t.label !== "official") h += `<div class="flags" data-start="${esc(JSON.stringify(startFlags))}" ${startFlags.length ? "" : "hidden"}>${startFlags.length ? `<p class="flags-h"><b>${startFlags.length}</b> red flag${startFlags.length > 1 ? "s" : ""} found <span class="muted">· more checks running</span></p><ul>${startFlags.map((f) => `<li><span aria-hidden="true">✕</span>${esc(f)}</li>`).join("")}</ul>` : ""}</div>`;
  h += alw;
  if (t.claim) {
    const c = t.claim;
    h += c.status === "pending"
      ? `<div class="warn">${ICON.alert}<span><b>A claim for this contract is in its public waiting period.</b> It becomes official on ${when(Math.floor(c.effective / 1000))}${c.x_handle ? `, proven by @${esc(c.x_handle)}` : ""}${c.website ? ` and ${esc(c.website)}` : ""}, unless someone disputes it. <button class="chip" type="button" data-dispute="${esc(c.id)}">Dispute this claim</button></span></div>`
      : `<div class="warn">${ICON.alert}<span><b>A claim for this contract is under review.</b> A reviewer decides which contract is the project's. Until then it is not official.</span></div>`;
  }
  if (t.indexed === false) h += `<div class="warn">${ICON.alert}<span>Not launched through an indexed launchpad: deployed directly. Its ticker was read live from the contract.</span></div>`;
  if (t.bidiOverride) h += `<div class="warn big">${ICON.alert}<span><b>This ticker uses a hidden right-to-left character.</b> It is stored as "${esc(t.symbol.replace(/[\u202A-\u202E\u2066-\u2069]/g, ""))}" but wallets show it reversed, as $${esc(tickerKey(t.symbol))}.</span></div>`;
  if (bad) {
    h += `<div class="compare"><div><h3>${avatar(t, 22)}This contract</h3>${facts(t)}</div><div><h3>${avatar({ ...t.official, label: "official" }, 22)}Official $${esc(t.official.symbol)}</h3>
      <dl class="kv"><dt>Ticker</dt><dd>$${esc(t.official.symbol)}</dd><dt>Name</dt><dd>${esc(t.official.name || "—")}</dd><dt>Contract</dt><dd>${addrBlock(t.official.address)}</dd>
      <dt>Source</dt><dd>${t.official.tier === 0 ? "Issuer registry" : "Creator claim"}</dd></dl>
      <p><button class="btn btn-ghost" type="button" data-go="${esc(t.official.address)}">Open official</button></p></div></div>
      <p class="mono-label mkt-label">Market &amp; safety, side by side</p>
      <div class="compare"><div><h3><i class="dot m"></i>This contract</h3><div data-mkt="${esc(t.address)}"></div></div><div><h3><i class="dot g"></i>Official $${esc(t.official.symbol)}</h3><div data-mkt="${esc(t.official.address)}"></div></div></div>`;
    if (t.mixedScript && !t.bidiOverride) h += `<div class="warn">${ICON.alert}<span>This ticker uses letters from other alphabets that look like Latin ones, a common way to imitate another ticker.</span></div>`;
  } else {
    h += `<div class="compare"><div>${facts(t)}</div><div><p class="mono-label mkt-label">Market &amp; safety</p><div data-mkt="${esc(t.address)}"></div></div></div>`;
    if (t.sameTicker > 0) h += `<p><button class="btn btn-ghost" type="button" data-go="${esc(t.symbol)}">See all ${t.sameTicker + 1} $${esc(t.symbol)} contracts</button></p>`;
  }
  if (t.launchpad !== "registry") h += `<p class="mono-label mkt-label">Who launched it</p><div class="dev-box" data-dev="${esc(t.address)}"><p class="small"><span class="spin"></span> Reading the launcher's history…</p></div>`;
  h += `<p class="mono-label mkt-label">Claims check · is it who it says it is?</p><div class="ct-box" data-larp="${esc(t.address)}"><p class="small"><span class="spin"></span> Checking its name, logo, linked post, website and repo…</p></div>`;
  h += `<p class="mono-label mkt-label">Contract checks</p><div class="ct-box" data-ct="${esc(t.address)}"><p class="small"><span class="spin"></span> Reading the code, owner and proxy slot…</p></div>`;
  return h;
}
function verdictSymbol(r) {
  let h = "";
  if (r.official) {
    h += `<div class="v-head">${avatar({ ...r.official, label: "official" }, 72)}<span class="stamp official">Official</span><div><p class="v-title">The official $${esc(r.official.symbol)}</p>
      <p class="v-text">${r.official.tier === 0 ? "Listed in the issuer's own registry." : "Claimed by its creator wallet and confirmed publicly."} ${r.sameTicker ? `${r.sameTicker} other contract${r.sameTicker > 1 ? "s" : ""} use this ticker. Only this one is official.` : ""}</p>
      ${r.official.tier === 0 && r.others.some((o) => o.stockTickerOnly) ? `<p class="v-text note-amb">Looking for a memecoin called $${esc(r.key)}? Contracts below marked “Stock's ticker · other token” have a different name: they are separate tokens, and none of them is proven official.</p>` : ""}</div></div>
      <div class="compare"><div><dl class="kv"><dt>Name</dt><dd>${esc(r.official.name || "—")}</dd><dt>Contract</dt><dd>${addrBlock(r.official.address)}</dd></dl></div><div><p class="mono-label mkt-label">Market &amp; safety</p><div data-mkt="${esc(r.official.address)}"></div></div></div>
      <p class="mono-label mkt-label">Contract checks</p><div class="ct-box" data-ct="${esc(r.official.address)}"><p class="small"><span class="spin"></span> Reading the code, owner and proxy slot…</p></div>`;
  } else if (r.officialForSimilarTicker) {
    const o = r.officialForSimilarTicker;
    h += `<div class="v-head"><span class="stamp bad">Lookalike</span><div><p class="v-title">Did you mean $${esc(o.symbol)}?</p>
      <p class="v-text">$${esc(r.key)} reads like $${esc(o.symbol)}, which has an official contract. Contracts named $${esc(r.key)} are not it.</p></div></div>
      <div class="compare" style="grid-template-columns:1fr"><div><dl class="kv"><dt>Official</dt><dd>$${esc(o.symbol)} · ${esc(o.name || "")}</dd><dt>Contract</dt><dd>${addrBlock(o.address)}</dd></dl></div></div>`;
  } else {
    h += `<div class="v-head"><span class="stamp unv">No official</span><div><p class="v-title">No official $${esc(r.key)} yet</p>
      <p class="v-text">${r.sameTicker ? `${r.sameTicker} contract${r.sameTicker > 1 ? "s" : ""} use $${esc(r.key)}${r.similar ? ` and ${r.similar} use a lookalike` : ""}. None has been proven official, so get the contract from the project's own X or website.` : "No contract with this ticker has been indexed."}</p></div></div>`;
    if (r.first && r.sameTicker > 1 && !(r.first.creatorLaunches > 50)) h += `<div class="first-card"><p class="mono-label">Deployed first · ${when(r.first.ts)}</p><div class="table">${row({ ...r.first, label: "unverified", sameTicker: 0, first: true })}</div>
      <p class="small">Being first is a clue, not proof: copies sometimes launch before the real project, and the real project sometimes relaunches. Match it against the contract the project posts on its own X or website.${r.first.creatorLaunches >= 20 ? ` <b class="warn-text">Its launcher made ${r.first.creatorLaunches >= 1000 ? "1000+" : r.first.creatorLaunches} tokens.</b>` : ""}</p></div>`;
  }
  if (r.others.length) {
    const pickN = r.others.slice(0, 8).map((o) => ({ address: o.address, label: o.label, launchpadName: o.launchpadName }));
    h += `<div class="others"><div class="others-head"><p class="mono-label">Other contracts using $${esc(r.key)} · newest first${r.sameTicker > r.others.length ? ` · showing ${r.others.length} of ${fmt(r.sameTicker)}` : ""}</p>${r.others.length > 1 ? `<button class="btn btn-ghost" type="button" data-compare="${esc(JSON.stringify(pickN))}"${!r.official && !r.officialForSimilarTicker ? " data-auto" : ""}>Compare ${pickN.length} by trading</button>` : ""}</div><div class="cmp"></div><div class="table">${r.others.map((o) => row({ ...o, label: o.label, sameTicker: 0 })).join("")}</div></div>`;
  }
  return h;
}
$("#verdict").addEventListener("click", (e) => {
  const g = e.target.closest("[data-go]"); if (g) return runSearch(g.dataset.go);
  const d = e.target.closest("[data-dev-go]"); if (d) { e.preventDefault(); return showDev(d.dataset.devGo); }
  const c = e.target.closest("[data-compare]"); if (c) return compareMarkets(c);
  const r = e.target.closest("[data-q],[data-row]"); if (r && !e.target.closest(".icon-btn,[data-star]")) { e.preventDefault(); runSearch(r.dataset.q || r.dataset.row); }
});

// ---------- lookalike tester ----------
function scriptOf(c) {
  if (/\p{Script=Latin}/u.test(c)) return "latin";
  if (/\p{Script=Cyrillic}/u.test(c)) return "cyrillic";
  if (/\p{Script=Greek}/u.test(c)) return "greek";
  if (/\p{N}/u.test(c)) return "digit";
  if (/[​-‏⁠-⁯﻿­]/.test(c)) return "hidden";
  return "other";
}
let testT = 0;
function test() {
  const raw = $("#tt").value;
  const chars = [...raw];
  $("#glyphs").innerHTML = chars.slice(0, 24).map((c) => {
    const s = scriptOf(c);
    const cls = s === "hidden" ? "hidden" : ["cyrillic", "greek"].includes(s) ? "alien" : "";
    const show = s === "hidden" ? "·" : c;
    return `<div class="glyph ${cls}" title="U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}"><b>${esc(show)}</b><span>${s === "hidden" ? "invisible" : s}</span></div>`;
  }).join("");
  const key = tickerKey(raw), sk = skeleton(raw), mixed = mixedScript(raw);
  $("#t-key").textContent = key ? "$" + key : "—";
  $("#t-skel").textContent = sk ? "$" + sk : "—";
  $("#t-mixed").textContent = key ? (mixed ? "Yes" : "No") : "—";
  const v = $("#t-verdict");
  if (!key) { v.textContent = ""; return; }
  v.textContent = key !== sk ? `Treated as a lookalike of $${sk}.` : "Reads as itself.";
  clearTimeout(testT);
  testT = setTimeout(async () => {
    try {
      const r = await api(`/api/resolve?symbol=${encodeURIComponent(sk)}&limit=1`);
      if ($("#tt").value !== raw) return;
      const o = r.official;
      v.innerHTML = `${key !== sk ? `Treated as a lookalike of <b>$${esc(sk)}</b>. ` : ""}${o ? `Official $${esc(o.symbol)}: <span class="mono">${short(o.address)}</span>.` : `No official $${esc(sk)} yet.`} ${fmt(r.sameTicker + r.similar + (o ? 1 : 0))} indexed contract${r.sameTicker + r.similar === 0 && !o ? "s" : ""} read as $${esc(sk)}.`;
    } catch { /* keep the local verdict */ }
  }, 280);
}
$("#tt").addEventListener("input", test);
$("#try-chips").innerHTML = ["ΡΕΡΕ", "PEPE2", "S0L", "TSLA OFFICIAL", "ＴＳＬＡ", "WAR​REN"].map((t) => `<button class="chip" type="button" data-t="${esc(t)}">${esc(t.replace("​", "·"))}</button>`).join("");
$("#try-chips").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (b) { $("#tt").value = b.dataset.t; test(); } });
$("#tricks").addEventListener("click", (e) => {
  const b = e.target.closest("[data-t]"); if (!b) return;
  $("#tt").value = b.dataset.t; test();
  for (const x of $("#tricks").querySelectorAll("button")) x.classList.toggle("on", x === b);
});
test();

// ---------- how it works ----------
let flowI = 0, flowAuto = !STILL;
function setFlow(i) {
  flowI = i;
  $$(".step").forEach((s, k) => s.classList.toggle("on", k === i));
  $("#flow-fill").style.width = `${((i + 1) / 4) * 100}%`;
}
$$(".step").forEach((s) => s.addEventListener("click", () => { flowAuto = false; setFlow(Number(s.dataset.i)); }));
setInterval(() => { if (flowAuto && !document.hidden) setFlow((flowI + 1) % 4); }, 3500);

// ---------- claim ----------
let claim = null;
const cstatus = (m, err) => { const s = $("#c-status"); s.innerHTML = m; s.classList.toggle("err", !!err); };
const stepState = (n) => ["#cs1", "#cs2", "#cs3"].forEach((id, i) => { $(id).classList.toggle("on", i === n); $(id).classList.toggle("done", i < n); });
async function ensureChain(eth) {
  const id = "0x" + (4663).toString(16);
  try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] }); } catch (e) {
    if (e.code !== 4902) throw e;
    await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: id, chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"], blockExplorerUrls: [EXPLORER] }] });
  }
}
$("#c-start").addEventListener("click", async () => {
  const eth = window.ethereum;
  const token = $("#c-token").value.trim();
  if (!ADDR.test(token)) return cstatus("Enter your token's contract address (0x…).", true);
  if (!$("#c-x").value.trim() && !$("#c-web").value.trim()) return cstatus("Add your project's X handle or website: it's where you'll prove it publicly.", true);
  if (!eth) return cstatus("No wallet in this browser. Open this page inside your wallet app (MetaMask, Coinbase Wallet, Rabby…) with the wallet that launched the token.", true);
  const btn = $("#c-start"); btn.disabled = true;
  try {
    cstatus("Connect the wallet that launched the token…");
    const [account] = await eth.request({ method: "eth_requestAccounts" });
    await ensureChain(eth);
    claim = await api("/api/claims", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, claimant: account, xHandle: $("#c-x").value.trim(), website: $("#c-web").value.trim() }) });
    const td = claim.typedData;
    const payload = { types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "salt", type: "bytes32" }], ...td.types },
      domain: td.domain, primaryType: td.primaryType, message: td.message };
    cstatus("Sign the message in your wallet. It costs nothing and approves nothing.");
    const signature = await eth.request({ method: "eth_signTypedData_v4", params: [account, JSON.stringify(payload)] });
    claim = await api(`/api/claims/${claim.id}/sign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signature }) });
    stepState(1);
    $("#c-proof").hidden = false;
    $("#c-handle").textContent = claim.x ? "@" + claim.x : "your project's X";
    $("#c-post").textContent = `Our official contract on Robinhood Chain:\n${claim.token}\nVerification: ${claim.code}`;
    $("#c-wellknown").textContent = claim.website ? `https://${claim.website}/.well-known/pinnedca.json` : "your website";
    $("#c-file").textContent = JSON.stringify({ chainId: 4663, tokens: [claim.token] }, null, 2);
    $("#c-verify-x").disabled = !claim.x; $("#c-verify-web").disabled = !claim.website;
    cstatus(`Signed as the token's ${esc(claim.role)}. Finish the public step within 30 minutes.`);
  } catch (e) { cstatus(esc(e.message || "Cancelled"), true); } finally { btn.disabled = false; }
});
async function finish(path, body, btn) {
  if (!claim) return;
  btn.disabled = true;
  try {
    claim = await api(`/api/claims/${claim.id}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    if (claim.status === "pending") {
      stepState(2);
      $("#c-done").innerHTML = `Proven. It becomes official on <b>${when(Math.floor(claim.effective / 1000))}</b> unless someone disputes it. The waiting period protects you if an account gets hacked or an impostor claims your ticker.`;
      cstatus(""); loadChanges();
    } else if (claim.status === "official") { stepState(3); $("#c-done").innerHTML = `Done. ${addrBlock(claim.token)} is now the official contract for its ticker.`; cstatus(""); loadChanges(); }
    else cstatus(`Status: ${esc(claim.status)}${claim.reason ? `. ${esc(claim.reason)}` : ""}`, claim.status === "rejected");
  } catch (e) { cstatus(esc(e.message), true); } finally { btn.disabled = false; }
}
$("#c-verify-x").addEventListener("click", (e) => finish("x", { url: $("#c-url").value.trim() }, e.currentTarget));
$("#c-verify-web").addEventListener("click", (e) => finish("website", null, e.currentTarget));

// ---------- use the list ----------
const origin = location.origin;
$("#u-list").textContent = `${origin}/tokenlist.json`;
$("#u-api").textContent = `curl ${origin}/api/check/0x…\n\n→ { "label": "same_ticker",\n    "official": { "address": "0x…" } }`;
function badge() {
  const a = $("#b-addr").value.trim();
  const addr = ADDR.test(a) ? a : (feed.find((t) => t.label === "official")?.address || "0x0bd7d308f8e1639fab988df18a8011f41eacad73");
  $("#b-prev").innerHTML = `<img src="/badge/${addr}.svg" alt="PinnedCA status badge" height="20">`;
  $("#b-code").textContent = `<a href="${origin}/?q=${addr}"><img src="${origin}/badge/${addr}.svg" alt="PinnedCA status"></a>`;
}
$("#b-addr").addEventListener("input", badge);
badge();

// ---------- change log ----------
let changes = [], changeFilter = "all";
const changeRow = (c) => `<div class="change"><span class="when">${new Date(c.ts).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
    <span class="act ${esc(c.action)}">${esc(c.action)}</span><span class="sym">$${esc(c.symbol || "?")}</span><span class="why">${esc(c.detail || "")} · <span class="mono">${short(c.address)}</span></span></div>`;
async function loadChanges() {
  changes = await api("/api/changelog?limit=500");
  renderChanges();
}
function renderChanges() {
  const isSync = (c) => c.action === "add" && /registry/i.test(c.detail || "");
  const list = changes.filter((c) => changeFilter === "all" || (changeFilter === "remove" ? c.action === "remove" : !isSync(c) && c.action !== "remove"));
  // consecutive issuer-registry additions collapse into one line you can open
  const out = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (isSync(c) && last?.group && Math.abs(last.ts - c.ts) < 3600_000) { last.items.push(c); continue; }
    out.push(isSync(c) ? { group: true, ts: c.ts, items: [c] } : c);
  }
  $("#changes").innerHTML = out.slice(0, 14).map((x, i) => !x.group ? changeRow(x) : x.items.length === 1 ? changeRow(x.items[0])
    : `<details class="change-group"><summary class="change"><span class="when">${new Date(x.ts).toISOString().slice(0, 16).replace("T", " ")} UTC</span><span class="act add">sync</span><span class="sym">${x.items.length} tokens</span><span class="why">Added from the issuer's public stock-token registry <span class="more-hint">Show all</span></span></summary>
      <div class="group-items">${x.items.map((c) => `<span class="gi">$${esc(c.symbol || "?")}</span>`).join("")}</div></details>`).join("")
    || `<p class="empty">${changeFilter === "all" ? "No changes yet." : changeFilter === "remove" ? "Nothing has been removed so far." : "No claims or disputes yet. The first creator claims will appear here, with their 24-hour public waiting period."}</p>`;
}
$$("#log-sec .seg button").forEach((b) => b.addEventListener("click", () => {
  $$("#log-sec .seg button").forEach((x) => x.setAttribute("aria-selected", x === b));
  changeFilter = b.dataset.c; renderChanges();
}));

// ---------- watchlist (this device only) ----------
const WKEY = "pca.watch";
const watchList = () => { try { const v = JSON.parse(localStorage.getItem(WKEY)); return Array.isArray(v) ? v.filter((w) => w && ADDR.test(w.address)) : []; } catch { return []; } };
const saveWatch = (l) => { localStorage.setItem(WKEY, JSON.stringify(l.slice(0, 24))); renderWatch(); syncStars(); };
const watching = (a) => watchList().some((w) => w.address === a);
function starBtn(t) {
  const on = watching(t.address);
  return `<button class="star${on ? " on" : ""}" type="button" data-star="${esc(t.address)}" data-sym="${esc(t.symbol || "")}" data-label="${esc(t.label || "")}" aria-pressed="${on}" aria-label="${on ? "Remove from watchlist" : "Add to watchlist"}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/></svg><span>${on ? "Watching" : "Watch"}</span></button>`;
}
function syncStars() {
  $$("[data-star]").forEach((b) => {
    const on = watching(b.dataset.star);
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
    b.setAttribute("aria-label", on ? "Remove from watchlist" : "Add to watchlist");
    b.querySelector("span").textContent = on ? "Watching" : "Watch";
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-star]"); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const l = watchList(), a = b.dataset.star;
  if (l.some((w) => w.address === a)) { saveWatch(l.filter((w) => w.address !== a)); toast("Removed from watchlist"); }
  else { saveWatch([{ address: a, symbol: b.dataset.sym, label: b.dataset.label, added: Date.now() }, ...l]); toast(`Watching $${b.dataset.sym || short(a)}`); if (!STILL) b.classList.add("pop"); }
}, true);
function renderWatch() {
  const l = watchList();
  $("#watch").hidden = !l.length;
  $("#watch-grid").innerHTML = l.map((w) => {
    const m = lite.get(w.address);
    return `<div class="wcard${w.changed ? " changed" : ""}">
      <div class="wtop"><button class="wsym" type="button" data-go="${esc(w.address)}">${avatar(w, 34)}$${esc(w.symbol || "?")}</button>${starBtn(w)}</div>
      ${pill(w.label || "unknown")}
      ${w.changed ? `<p class="wnote">Label changed from “${esc((STATUS[w.changed] || STATUS.unknown).text)}”</p>` : ""}
      <div class="wm"><span>Liquidity <b>${m ? (m.liquidityUsd == null ? "—" : usd(m.liquidityUsd)) : "…"}</b></span><span>24h trades <b>${m ? fmt(m.swaps24h) : "…"}</b></span></div>
      <span class="mono small">${esc(short(w.address))}</span>
    </div>`;
  }).join("")
    // empty slots: show where the next starred contracts go and how to add one
    + Array.from({ length: Math.max(1, 4 - l.length) }, (_, i) => `<div class="wcard wslot" aria-hidden="${i ? "true" : "false"}"><span class="wslot-star">☆</span>${i ? "" : `<p>Star any contract from the live feed or a check. It's re-checked every minute.</p><a href="#live">Open the live feed →</a>`}</div>`).join("");
}
let watchBusy = false;
async function refreshWatch() {
  if (watchBusy) return;
  const l = watchList(); if (!l.length) return;
  watchBusy = true;
  let changed = false;
  const upd = new Map();
  try {
    for (const w of l) {
      try {
        const t = await api(`/api/check/${w.address}`);
        const u = { label: t.label, symbol: t.symbol || w.symbol, changed: w.changed };
        if (t.label && w.label && t.label !== w.label) { u.changed = w.label; changed = true; toast(`$${w.symbol}: label changed to ${(STATUS[t.label] || STATUS.unknown).text}`); }
        upd.set(w.address, u);
        if (!lite.has(w.address)) { const m = await api(`/api/market/${w.address}?lite=1`).catch(() => null); if (m) lite.set(w.address, m); }
      } catch { /* keep the last known label */ }
    }
  } finally { watchBusy = false; }
  localStorage.setItem(WKEY, JSON.stringify(watchList().map((w) => (upd.has(w.address) ? { ...w, ...upd.get(w.address) } : w))));
  renderWatch();
  if (changed && !STILL) $("#watch").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
$("#watch-grid").addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) runSearch(g.dataset.go); });
$("#watch-clear").addEventListener("click", () => { saveWatch([]); toast("Watchlist cleared"); });

// ---------- recent checks, paste, keyboard ----------
const RKEY = "pca.recent";
const recents = () => { try { const v = JSON.parse(localStorage.getItem(RKEY)); return Array.isArray(v) ? v.filter((r) => r && typeof r.q === "string") : []; } catch { return []; } };
function remember(q, label) {
  const l = [{ q, label }, ...recents().filter((r) => r.q.toLowerCase() !== q.toLowerCase())].slice(0, 6);
  localStorage.setItem(RKEY, JSON.stringify(l)); renderRecents();
}
function renderRecents() {
  const l = recents();
  $("#recent").hidden = !l.length;
  $("#recent").innerHTML = `<span class="chips-k">Recent</span>` + l.map((r) => `<button class="chip ghost" type="button" data-q="${esc(r.q)}"><i class="dot ${(STATUS[r.label] || STATUS.unknown).dot}"></i>${esc(ADDR.test(r.q) ? short(r.q) : "$" + r.q.replace(/^\$/, "").toUpperCase())}</button>`).join("");
}
$("#recent").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) runSearch(b.dataset.q); });
$("#paste").addEventListener("click", async () => {
  let text = "";
  try { text = (await navigator.clipboard.readText()).trim(); } catch { $("#q").focus(); return toast("Clipboard blocked: press Ctrl+V in the box"); }
  const m = text.match(/0x[0-9a-fA-F]{40}/);
  const q = m ? m[0] : text.replace(/^\$/, "").slice(0, 40);
  if (!q) return toast("Clipboard is empty");
  $("#q").value = q; runSearch(q);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !/input|textarea|select/i.test(document.activeElement?.tagName || "")) { e.preventDefault(); $("#q").focus(); $("#q").select(); }
  if (e.key === "Escape" && document.activeElement === $("#q")) $("#q").blur();
});
// pasting a contract straight into the box checks it at once
$("#q").addEventListener("paste", (e) => {
  const t = (e.clipboardData?.getData("text") || "").trim(), m = t.match(/^0x[0-9a-fA-F]{40}$/);
  if (m) { e.preventDefault(); $("#q").value = m[0]; runSearch(m[0]); }
});

// ---------- wallet check ----------
async function walletCheck(addr) {
  const out = $("#wallet-out");
  if (!ADDR.test(addr)) { out.innerHTML = `<p class="warn">${ICON.alert}<span>Paste a wallet address: 0x followed by 40 characters.</span></p>`; return; }
  $("#w-addr").value = addr;
  history.replaceState(null, "", `?wallet=${addr}#wallet`);
  const btn = $("#w-go"); btn.disabled = true;
  const t0 = Date.now();
  out.innerHTML = `<div class="w-run"><div class="w-bar"><i id="w-fill"></i></div><p class="small" id="w-msg">Reading balances on every official contract, its copies and this week's launches…</p></div>`;
  const timer = setInterval(() => { const f = $("#w-fill"); if (f) f.style.width = Math.min(95, ((Date.now() - t0) / 350)) + "%"; const m = $("#w-msg"); if (m) m.textContent = `Reading balances on every official contract, its copies and this week's launches… ${Math.round((Date.now() - t0) / 1000)}s`; }, 250);
  try {
    const r = await api(`/api/wallet/${addr}`);
    const copies = r.items.filter((i) => (i.label === "same_ticker" || i.label === "lookalike") && !i.stockTickerOnly);
    const rest = r.items.filter((i) => !copies.includes(i));
    const amount = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : n >= 0.0001 ? String(Number(n.toPrecision(4))) : "< 0.0001";
    const line = (i) => `<div class="w-item ${i.label}">${avatar(i, 32)}<div class="w-main"><b>$${esc(i.symbol)}</b> <span class="small">${esc(i.name || "")}</span><br>${pill(i.label)}</div>
      <div class="w-bal mono">${amount(i.balance)}</div>
      <div class="w-act">${i.official && i.label !== "official" ? `<span class="small">Real one: </span><button class="chip" type="button" data-wgo="${esc(i.official.address)}">${short(i.official.address)}</button>` : ""}<button class="chip" type="button" data-wgo="${esc(i.address)}">Details</button></div></div>`;
    out.innerHTML = `<div class="w-sum">
        <div class="${copies.length ? "bad" : "ok"}"><b>${copies.length}</b><span>copies of an official ticker</span></div>
        <div><b>${r.summary.official}</b><span>official contracts</span></div>
        <div><b>${r.summary.unverified}</b><span>unverified (recent launches)</span></div>
        <div><b>${fmt(r.checked)}</b><span>contracts checked</span></div></div>
      ${copies.length ? `<div class="warn big">${ICON.alert}<span><b>${copies.length} token${copies.length > 1 ? "s" : ""} in this wallet ${copies.length > 1 ? "are" : "is"} not the official contract for ${copies.length > 1 ? "their" : "its"} ticker.</b> Their price is not the real token's price. Compare each one with the real contract below.</span></div>` : `<p class="ok-note">No copies of an official ticker found in this wallet.</p>`}
      <div class="w-list">${[...copies, ...rest].map(line).join("") || `<p class="small">No balances on the contracts we track.</p>`}</div>
      <p class="small">${esc(r.scope)} Older tokens without an official contract are not included.</p>`;
  } catch (e) { out.innerHTML = `<p class="warn">${ICON.alert}<span>${esc(e.message)}</span></p>`; }
  finally { clearInterval(timer); btn.disabled = false; }
}
$("#wallet-form").addEventListener("submit", (e) => { e.preventDefault(); walletCheck($("#w-addr").value.trim()); });
$("#w-connect").addEventListener("click", async () => {
  if (!window.ethereum) return toast("No browser wallet found: paste the address instead");
  try { const [a] = await window.ethereum.request({ method: "eth_requestAccounts" }); if (a) walletCheck(a); } catch { toast("Wallet request cancelled"); }
});
$("#wallet-out").addEventListener("click", (e) => { const b = e.target.closest("[data-wgo]"); if (b) runSearch(b.dataset.wgo); });

// ---------- leaderboard ----------
let boardH = 24;
async function loadBoard() {
  const out = $("#board-out");
  try {
    const b = await api(`/api/leaderboard?hours=${boardH}`);
    const maxL = Math.max(1, ...b.launchpads.map((p) => p.launches));
    out.innerHTML = `<div class="board-grid">
      <div class="card"><p class="mono-label">Most launches by one address</p>
        <ol class="b-list">${b.launchers.slice(0, 10).map((w, i) => `<li><span class="rank">${String(i + 1).padStart(2, "0")}</span><button class="b-addr" type="button" data-dev-go="${esc(w.address)}">${short(w.address)}</button>
          <span class="b-n">${fmt(w.launches)}</span><span class="b-pct ${w.reusedPct >= 50 ? "bad" : ""}">${w.reusedPct}% reused</span><span class="small b-pads">${esc(w.launchpads.slice(0, 2).join(", "))}</span></li>`).join("")}</ol></div>
      <div class="card"><p class="mono-label">Launchpads · share of launches that reused a ticker</p><p class="b-legend"><i class="g"></i>launches <i class="r"></i>reused a ticker</p>
        <div class="b-pads-bars">${b.launchpads.slice(0, 10).map((p) => `<div class="b-bar"><span class="b-name">${esc(p.name)}</span><span class="b-track"><i style="width:${(p.launches / maxL) * 100}%"></i><i class="r" style="width:${(p.reused / maxL) * 100}%"></i></span><span class="b-v">${fmt(p.launches)} · <b>${p.reusedPct}%</b></span></div>`).join("")}</div></div>
      <div class="card"><p class="mono-label">Official tickers copied most</p>
        <ol class="b-list">${b.copiedOfficials.length ? b.copiedOfficials.slice(0, 10).map((c, i) => `<li><span class="rank">${String(i + 1).padStart(2, "0")}</span>${avatar({ address: c.official, symbol: c.symbol, label: "official" }, 24)}<button class="b-addr" type="button" data-bgo="${esc(c.ticker)}">$${esc(c.symbol)}</button><span class="b-n bad">${fmt(c.copies)} ${c.copies === 1 ? "copy" : "copies"}</span></li>`).join("") : `<li class="small">No copies of official tickers in this window.</li>`}</ol></div>
    </div><p class="small">${fmt(b.launches)} launches in the last ${boardH === 24 ? "24 hours" : "7 days"}. Updated every 5 minutes.</p>`;
  } catch (e) { out.innerHTML = `<p class="small">${esc(e.message)}</p>`; }
}
$("#board-out").addEventListener("click", (e) => {
  const d = e.target.closest("[data-dev-go]"); if (d) return showDev(d.dataset.devGo);
  const g = e.target.closest("[data-bgo]"); if (g) return runSearch(g.dataset.bgo);
});
$$("[data-bh]").forEach((b) => b.addEventListener("click", () => {
  boardH = Number(b.dataset.bh); $$("[data-bh]").forEach((x) => x.setAttribute("aria-selected", String(x === b))); loadBoard();
}));

$("#u-rss").textContent = `${origin}/feed/TSLA.rss`;
function embedCode() {
  const a = $("#b-addr").value.trim();
  const addr = ADDR.test(a) ? a : "0x322f0929c4625ed5bad873c95208d54e1c003b2d";
  $("#u-embed").textContent = `<iframe src="${origin}/embed/${addr}" width="360" height="132" style="border:0" allow="clipboard-write" title="Official contract"></iframe>`;
}
$("#b-addr").addEventListener("input", embedCode); embedCode();

// ---------- boot ----------
const P0 = new URLSearchParams(location.search);
const q0 = P0.get("q"), dev0 = P0.get("dev"), w0 = P0.get("wallet");
if (q0) runSearch(q0); else if (dev0 && ADDR.test(dev0)) showDev(dev0);
if (w0 && ADDR.test(w0)) walletCheck(w0).then(() => $("#wallet").scrollIntoView());
renderRecents();
renderWatch();
// new launches arrive by push (Server-Sent Events); polling is the fallback while the stream is down
let stream = null;
function connectStream() {
  if (!("EventSource" in window)) return;
  stream = new EventSource("/api/stream");
  stream.addEventListener("launches", (e) => {
    try {
      const l = JSON.parse(e.data).filter((t) => (t.block || 0) > maxBlock).reverse();
      ingestLaunches(l);
    } catch { /* malformed event */ }
  });
}
const tick = () => Promise.allSettled([loadStats(), stream?.readyState === 1 ? null : loadFeed()]);
await tick();
connectStream();
loadActivity().catch(() => {});
loadBars().catch(() => {});
loadChanges().catch(() => {});
loadBoard();
setInterval(() => { if (!document.hidden) loadBoard(); }, 300_000);
refreshWatch();
setInterval(() => { if (!document.hidden) tick(); }, 5000);
setInterval(() => { if (!document.hidden) loadActivity().catch(() => {}); }, 20_000);
setInterval(() => { if (!document.hidden) loadBars().catch(() => {}); }, 60_000);
setInterval(() => { if (!document.hidden) refreshWatch(); }, 60_000);

// public dispute of a claim in its waiting period
document.addEventListener("click", (e) => { const b = e.target.closest("[data-dispute]"); if (b) disputeDialog(b.dataset.dispute, b); });

// ---------- shortened addresses ("0x322f…3b2d", as they appear in posts) ----------
function verdictPartial(r) {
  const n = r.result.length;
  return `<div class="v-head"><span class="stamp amb">Incomplete</span><div><p class="v-title">That address is shortened</p>
    <p class="v-text">A contract address has 42 characters. Shortened ones like <code>0x322f…3b2d</code> are how copies catch buyers: scammers create addresses that start and end with the same characters as the real one. Never buy from a shortened address; paste the full one.</p></div></div>
    ${r.prefix.length < 6 ? `<p class="small">Type at least the first 4 characters after 0x to look it up.</p>`
      : `<p class="mono-label mkt-label">${n ? `${n} indexed contract${n > 1 ? "s" : ""} start${n > 1 ? "" : "s"} with ${esc(r.prefix)}${r.suffix ? ` and end with ${esc(r.suffix)}` : ""}` : `No indexed contract starts with ${esc(r.prefix)}${r.suffix ? ` and ends with ${esc(r.suffix)}` : ""}`}</p>
      ${n ? `<div class="table">${r.result.map((t) => row(t)).join("")}</div>` : ""}${n > 1 ? `<p class="small warn-text">More than one contract matches: this is exactly how address copies work. Ask the project for the full address.</p>` : ""}`}`;
}

// ---------- data freshness, shown under every verdict ----------
// the verdict can render before the page's first stats call returns: fill the line in when it does
function freshLine() { return `<p class="fresh" data-fresh></p>`; }
async function fillFresh(root) {
  const el = $("[data-fresh]", root); if (!el) return;
  if (!stats) { try { stats = await api("/api/stats"); } catch { return; } }
  el.outerHTML = freshHtml();
}
function freshHtml() {
  const L = stats?.live;
  if (!L?.head) return "";
  const at = L.at > 1e12 ? L.at / 1000 : L.at;
  const s = Math.max(0, Math.round(Date.now() / 1000 - at));
  return `<p class="fresh"><i class="dot g"></i>Index live · block ${fmt(L.head)} · updated ${s < 90 ? `${s}s` : ago(at)} ago · <a href="/method.html">How we decide</a></p>`;
}

// ---------- dispute dialog (replaces prompt/alert) ----------
function disputeDialog(id, btn) {
  const d = document.createElement("dialog");
  d.className = "dlg";
  d.innerHTML = `<form method="dialog"><p class="mono-label">Dispute claim ${esc(id)}</p>
    <label>Why is this claim wrong?<textarea name="reason" rows="4" minlength="10" maxlength="240" required placeholder="The project's real contract is 0x… / the X account isn't the project's"></textarea></label>
    <label>Evidence link (optional)<input name="link" type="url" placeholder="https://x.com/project/status/…"></label>
    <p class="dlg-msg small" role="status"></p>
    <div class="dlg-act"><button class="btn btn-ghost btn-sm" value="cancel" formnovalidate>Cancel</button><button class="btn btn-orange btn-sm" value="send">Send dispute</button></div></form>`;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  d.querySelector("form").addEventListener("submit", async (e) => {
    if (e.submitter?.value !== "send") return;
    e.preventDefault();
    const f = new FormData(e.target), msg = d.querySelector(".dlg-msg");
    const reason = `${f.get("reason")}`.trim() + (f.get("link") ? ` Evidence: ${f.get("link")}` : "");
    try {
      const r = await fetch(`/api/claims/${id}/dispute`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      btn.textContent = "Disputed: sent to review"; btn.disabled = true;
      msg.textContent = `Sent. The claim is now held for a reviewer. Reference: ${id}.`;
      setTimeout(() => d.close(), 2200);
    } catch (err) { msg.textContent = `Not sent: ${err.message}`; msg.classList.add("warn-text"); }
  });
  d.showModal();
}
