// Hero visual: a diamond lattice where every real launch lights a node.
// Contracts sharing a ticker sit next to each other and are joined by a thread, so copy clusters are visible.
const COLORS = { official: "#4dff2e", same_ticker: "#ff3d3d", lookalike: "#ff3d3d", unverified: "#4a5245", unknown: "#4a5245" };
const LINE = "#142010";
// a ticker several contracts share while none is official reads cyan; one nobody else uses stays grey
const colorOf = (t) => (t.label === "unverified" && t.sameTicker > 0 ? "#e8ece4" : COLORS[t.label] || COLORS.unknown);
const TOP = 30;

export function makeLattice(canvas, { onPick } = {}) {
  const ctx = canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let W = 0, H = 0, dpr = 1, step = 56, points = [], nodes = [], hover = null, raf = 0, dirty = true;
  const byKey = new Map();

  function layout() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    step = W < 420 ? 44 : 56;
    points = [];
    // intersections of a rotated square grid (diamonds), leaving room for the log panel at the bottom
    const usableH = H - 150;
    // lines: x - (y - TOP) = k*step and x + (y - TOP) = m*step; they cross at x = i*step/2, y = TOP + j*step/2 with i+j even
    for (let j = 1; TOP + (j * step) / 2 < usableH; j++) {
      for (let i = 1; (i * step) / 2 < W - 10; i++) if ((i + j) % 2 === 0) points.push({ x: (i * step) / 2, y: TOP + (j * step) / 2, used: false });
    }
    for (const n of nodes) { const p = nearestFree(n.x, n.y) || n.p; if (p) { n.p.used = false; n.p = p; p.used = true; n.x = p.x; n.y = p.y; } }
    dirty = true;
  }

  function nearestFree(x, y) {
    let best = null, d = Infinity;
    for (const p of points) { if (p.used) continue; const e = (p.x - x) ** 2 + (p.y - y) ** 2; if (e < d) { d = e; best = p; } }
    return best;
  }

  function add(t, { quiet = false } = {}) {
    if (!points.length || nodes.some((n) => n.t.address === t.address)) return;
    const key = (t.symbol || "").toUpperCase();
    const mates = byKey.get(key) || [];
    let p;
    if (mates.length) { const m = mates[mates.length - 1]; p = nearestFree(m.x + (Math.random() - .5) * step, m.y + (Math.random() - .5) * step); }
    else { const free = points.filter((q) => !q.used); p = free[Math.floor(Math.random() * free.length)]; }
    if (!p) { drop(nodes[0]); return add(t, { quiet }); }
    p.used = true;
    const n = { t, p, x: p.x, y: p.y, born: quiet ? -1e9 : performance.now(), color: colorOf(t), key };
    nodes.push(n);
    mates.push(n); byKey.set(key, mates);
    if (nodes.length > Math.max(24, Math.floor(points.length * 0.45))) drop(nodes[0]);
    dirty = true;
  }

  function drop(n) {
    if (!n) return;
    n.p.used = false;
    nodes.splice(nodes.indexOf(n), 1);
    const mates = byKey.get(n.key) || [];
    mates.splice(mates.indexOf(n), 1);
    if (!mates.length) byKey.delete(n.key);
  }

  function draw(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // lattice
    ctx.strokeStyle = LINE; ctx.lineWidth = 1;
    ctx.beginPath();
    const usableH = H - 150;
    const span = usableH - TOP;
    for (let x = -Math.ceil(span / step) * step; x < W + span; x += step) {
      ctx.moveTo(x, TOP); ctx.lineTo(x + span, usableH);
      ctx.moveTo(x, TOP); ctx.lineTo(x - span, usableH);
    }
    ctx.stroke();
    // threads between contracts that share a ticker
    for (const [, mates] of byKey) {
      if (mates.length < 2) continue;
      ctx.strokeStyle = mates.some((m) => m.t.label === "official") ? "rgba(255,61,61,.6)" : "rgba(77,255,46,.35)";
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(mates[0].x, mates[0].y);
      for (const m of mates.slice(1)) ctx.lineTo(m.x, m.y);
      ctx.stroke(); ctx.setLineDash([]);
    }
    let animating = false;
    for (const n of nodes) {
      const age = (now - n.born) / 1000;
      if (!still && age < 1.6) {
        animating = true;
        ctx.strokeStyle = n.color; ctx.globalAlpha = 1 - age / 1.6;
        ctx.beginPath(); ctx.arc(n.x, n.y, 4 + age * 22, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
      }
      ctx.fillStyle = n.color;
      ctx.beginPath(); ctx.arc(n.x, n.y, n === hover ? 6 : 4, 0, Math.PI * 2); ctx.fill();
      if (n === hover || (!still && age < 4)) {
        ctx.font = "13px 'Share Tech Mono', monospace"; ctx.fillStyle = "#4dff2e";
        const label = `$${(n.t.symbol || "?").slice(0, 14)}`;
        const tx = Math.min(n.x + 9, W - ctx.measureText(label).width - 4);
        ctx.fillText(label, tx, n.y - 8);
        if (age < 4) animating = true;
      }
    }
    return animating;
  }

  function loop(now) {
    raf = 0;
    const more = draw(now);
    dirty = false;
    if (more) raf = requestAnimationFrame(loop);
  }
  function kick() { if (!raf) raf = requestAnimationFrame(loop); }

  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, d = 196;
    for (const n of nodes) { const e2 = (n.x - x) ** 2 + (n.y - y) ** 2; if (e2 < d) { d = e2; best = n; } }
    if (best !== hover) { hover = best; canvas.style.cursor = best ? "pointer" : "default"; kick(); }
  });
  canvas.addEventListener("pointerleave", () => { hover = null; kick(); });
  canvas.addEventListener("click", () => { if (hover && onPick) onPick(hover.t); });

  new ResizeObserver(() => { layout(); kick(); }).observe(canvas);
  layout();

  return {
    add(t, opts) { add(t, opts); kick(); },
    seed(list) { for (const t of list.slice().reverse()) add(t, { quiet: true }); kick(); },
  };
}
