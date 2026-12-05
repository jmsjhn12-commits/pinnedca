// Hero visual: a dot-matrix eye that watches the chain.
// It follows the pointer, glances at the search box while you type, narrows while a check runs,
// and its read-out shows the real latest launch or the result of your check.
// Art direction after a reference image shared by the user (used with its owner's permission); drawn here in code.

const GREEN = "#4ade80", RED = "#e879f9", AMBER = "#fbbf24";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const strip = (s) => String(s ?? "").replace(/[‪-‮⁦-⁩]/g, "").slice(0, 14);

// cheap repeatable noise for iris fibres and lashes
const hash = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };

export function makeEye(root) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canvas = document.createElement("canvas");
  canvas.className = "eye-cv";
  canvas.setAttribute("aria-hidden", "true");
  const hud = document.createElement("div");
  hud.className = "eye-hud";
  hud.setAttribute("aria-hidden", "true");
  hud.innerHTML = `<div class="eye-boxes"></div><ol class="eye-code"></ol>
    <dl class="eye-id"><div><dt>ID&gt;</dt><dd data-k="id">—</dd></div><div><dt>TICKER&gt;</dt><dd data-k="tk">—</dd></div>
    <div><dt>CLASS&gt;</dt><dd data-k="cls">—</dd></div><div><dt>Status&gt;</dt><dd data-k="st">Watching every launch</dd></div></dl>`;
  root.prepend(canvas);
  root.append(hud);
  const ctx = canvas.getContext("2d");
  const $k = (k) => hud.querySelector(`[data-k="${k}"]`);
  const boxes = hud.querySelector(".eye-boxes"), code = hud.querySelector(".eye-code");

  let W = 0, H = 0, dpr = 1, cell = 7, cx = 0, cy = 0, A = 0, B = 0, R = 0;
  // gaze is -1..1 on both axes; "to" is where the eye wants to look
  const gaze = { x: 0, y: 0, tx: 0, ty: 0 };
  let open = 1, blinkAt = performance.now() + 2500, pupil = 1, pupilTo = 1, tint = null, tintUntil = 0;
  let lastPointer = 0, idleNext = 0, visible = true, raf = 0, last = 0, dirty = true;

  function layout() {
    const r = root.getBoundingClientRect();
    W = r.width; H = r.height;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    cell = W < 420 ? 5 : W < 700 ? 6 : 7;
    cx = W * (W < 520 ? 0.5 : 0.4); cy = H * (W < 520 ? 0.38 : 0.45);
    A = Math.min(W * 0.44, H * 1.05);  // half width of the eye opening
    B = A * 0.46;                       // half height
    R = B * 0.86;                       // iris radius
    dirty = true;
  }

  // brightness 0..1 at a point: skin, lid fold, lashes, white, iris, pupil, catch-light
  function lum(x, y, ix, iy, pr) {
    const u = (x - cx) / A;
    const shape = 1 - u * u;
    const top = cy - B * 1.08 * open * Math.pow(Math.max(shape, 0), 0.8);
    const bot = cy + B * 0.82 * Math.pow(Math.max(shape, 0), 0.9);
    const inside = shape > 0 && y > top && y < bot && open > 0.08;
    if (!inside) {
      // skin: lit from above, falls off to the edges; dark crease above the lid; lashes along the upper lid
      const dx = (x - cx) / (A * 1.5), dy = (y - cy) / (B * 3.2);
      let s = 0.42 - 0.34 * Math.sqrt(dx * dx + dy * dy);
      const lidTop = cy - B * 1.08 * Math.pow(Math.max(shape, 0), 0.8);
      if (shape > -0.25) {
        const crease = Math.abs(y - (lidTop - B * 0.42));
        if (crease < B * 0.1) s -= 0.16 * (1 - crease / (B * 0.1));
        const d = top - y; // above the (possibly closing) lid edge
        if (d > -2 && d < B * 0.42 && shape > 0) {
          const strand = hash(Math.floor((x + d * (u * 0.9)) / 3.2));
          if (strand > 0.42 - d / (B * 1.4)) s = 0.02;
        }
        const below = y - bot;
        if (below > 0 && below < B * 0.16 && shape > 0) s -= 0.12 * (1 - below / (B * 0.16));
      }
      return clamp(s, 0, 1);
    }
    // white of the eye: shaded at the corners and under the lid
    let s = 0.95 - 0.42 * u * u;
    const underLid = (y - top) / (B * 0.5);
    if (underLid < 1) s -= 0.35 * (1 - underLid);
    const dx = x - ix, dy = y - iy, d = Math.sqrt(dx * dx + dy * dy) / R;
    if (d < 1) {
      const ang = Math.atan2(dy, dx);
      const fibre = 0.5 + 0.5 * Math.sin(ang * 31 + hash(Math.floor(ang * 9 + 40)) * 6);
      s = 0.8 - 0.3 * d + 0.22 * fibre * (1 - d * 0.6);
      if (d > 0.88) s = 0.12;               // dark ring at the iris edge
      if (underLid < 1) s -= 0.2 * (1 - underLid);
      if (d < pr) s = 0.03;                  // pupil
    }
    const hx = (x - (ix - R * 0.34)) / (R * 0.2), hy = (y - (iy - R * 0.36)) / (R * 0.2);
    if (hx * hx + hy * hy < 1 && open > 0.6) s = 1;
    return clamp(s, 0, 1);
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const ix = cx + gaze.x * A * 0.42, iy = cy + gaze.y * B * 0.28 + B * 0.04;
    const pr = 0.4 * pupil;
    // halftone: one path per brightness step keeps thousands of dots cheap
    const LEVELS = 10, paths = Array.from({ length: LEVELS }, () => new Path2D());
    const half = cell / 2;
    for (let y = half; y < H; y += cell) {
      for (let x = half; x < W; x += cell) {
        const l = lum(x, y, ix, iy, pr);
        if (l < 0.05) continue;
        const k = Math.min(LEVELS - 1, Math.floor(l * LEVELS));
        const rad = half * 0.95 * Math.pow((k + 1) / LEVELS, 0.75);
        paths[k].moveTo(x + rad, y); paths[k].arc(x, y, rad, 0, Math.PI * 2);
      }
    }
    for (let k = 0; k < LEVELS; k++) {
      const g = Math.round(70 + 185 * (k / (LEVELS - 1)));
      ctx.fillStyle = `rgb(${g},${g},${g})`;
      ctx.fill(paths[k]);
    }
    // tracking grid: blocky squares snapped around the iris, like a lock-on
    const now = performance.now();
    const col = tint && now < tintUntil ? tint : GREEN;
    const g = Math.max(8, Math.round(R * 0.25));
    const ox = Math.round(ix / g) * g, oy = Math.round(iy / g) * g;
    ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.globalAlpha = 0.85;
    ctx.beginPath();
    for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) {
      const x0 = ox + i * g - g / 2, y0 = oy + j * g - g / 2;
      const c = Math.hypot(i, j) * g;
      if (c <= R * 1.05) ctx.rect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, g, g);
    }
    ctx.stroke();
    // a lone block offset to one side, like the reference's stray target cell
    ctx.globalAlpha = 0.6;
    ctx.strokeRect(Math.round(ox + R * 1.35) + 0.5, Math.round(oy - g * 0.5) + 0.5, g, g);
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    raf = 0;
    if (!visible) return;
    const dt = Math.min(64, t - (last || t)); last = t;
    // idle: small saccades when nobody is moving the pointer
    if (t - lastPointer > 2600 && t > idleNext) {
      gaze.tx = (Math.random() * 2 - 1) * 0.8; gaze.ty = (Math.random() * 2 - 1) * 0.7;
      idleNext = t + 900 + Math.random() * 2200;
    }
    // eyes jump, they don't glide: fast approach with a short settle
    const k = 1 - Math.pow(0.0015, dt / 1000);
    const mx = (gaze.tx - gaze.x) * k, my = (gaze.ty - gaze.y) * k;
    if (Math.abs(mx) + Math.abs(my) > 0.0008) { gaze.x += mx; gaze.y += my; dirty = true; }
    if (Math.abs(pupilTo - pupil) > 0.003) { pupil += (pupilTo - pupil) * Math.min(1, dt / 160); dirty = true; }
    // blink every few seconds: 70 ms down, 110 ms up
    if (t > blinkAt) {
      const p = (t - blinkAt) / 180;
      open = p < 0.39 ? 1 - p / 0.39 : Math.min(1, (p - 0.39) / 0.61);
      if (p >= 1) { open = 1; blinkAt = t + 2400 + Math.random() * 4200; if (Math.random() < 0.18) blinkAt = t + 260; }
      dirty = true;
    }
    if (tint && t > tintUntil) { tint = null; dirty = true; }
    // ~40 fps is plenty for a halftone
    if (dirty) { draw(); dirty = false; }
    raf = requestAnimationFrame(frame);
  }
  const wake = () => { if (!raf && visible && !still) raf = requestAnimationFrame(frame); };

  function lookAtPoint(px, py) {
    const r = canvas.getBoundingClientRect();
    const dx = (px - (r.left + cx)) / Math.max(1, W * 0.6), dy = (py - (r.top + cy)) / Math.max(1, H * 0.6);
    gaze.tx = clamp(dx, -1, 1); gaze.ty = clamp(dy, -1, 1);
    lastPointer = performance.now();
    if (still) { gaze.x = gaze.tx; gaze.y = gaze.ty; draw(); }
    wake();
  }

  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") lookAtPoint(e.clientX, e.clientY); }, { passive: true });
  addEventListener("pointerdown", (e) => lookAtPoint(e.clientX, e.clientY), { passive: true });
  new ResizeObserver(() => { layout(); if (still) draw(); else wake(); }).observe(root);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting && !document.hidden; if (visible) wake(); }).observe(root);
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; if (visible) wake(); });

  // ---- read-out ----
  function setId({ address, symbol, cls, clsColor, status }) {
    if (address !== undefined) $k("id").textContent = short(address);
    if (symbol !== undefined) $k("tk").textContent = symbol ? `$${strip(symbol)}` : "—";
    if (cls !== undefined) { $k("cls").textContent = cls; $k("cls").style.color = clsColor || ""; }
    if (status !== undefined) $k("st").textContent = status;
  }
  const kind = (t) => t.label === "official" ? "g" : t.label === "same_ticker" || t.label === "lookalike" ? "m" : t.sameTicker ? "c" : "s";
  const recentBoxes = [];
  function pushCode(lines) {
    for (const l of lines) {
      const li = document.createElement("li");
      li.textContent = l;
      code.append(li);
    }
    while (code.children.length > 26) code.firstChild.remove();
  }
  function launch(t, quiet) {
    recentBoxes.unshift(kind(t)); recentBoxes.length = Math.min(recentBoxes.length, 8);
    boxes.innerHTML = recentBoxes.map((k) => `<i class="${k}"></i>`).join("");
    pushCode([`launch $${strip(t.symbol)}`, `${short(t.address)}`, `pad ${String(t.launchpadName || t.launchpad || "?").toLowerCase().replace(/\s+/g, "-")}`,
      t.label === "official" ? "registry: OFFICIAL" : t.sameTicker ? `${t.sameTicker} share ticker` : "ticker unique"]);
    if (!quiet && !scanning) {
      setId({ address: t.address, symbol: t.symbol, cls: t.label === "official" ? "OFFICIAL" : t.sameTicker ? "SHARED TICKER" : "UNVERIFIED", clsColor: t.label === "official" ? GREEN : t.label === "same_ticker" || t.label === "lookalike" ? RED : "", status: "New launch indexed" });
      // glance at the read-out, then back
      gaze.tx = -0.6; gaze.ty = 0.75; lastPointer = performance.now() - 1800; wake();
    }
  }
  let scanning = false;
  return {
    seed(list) { list.slice(0, 8).reverse().forEach((t) => launch(t, true)); const t = list[0]; if (t) setId({ address: t.address, symbol: t.symbol, cls: "LATEST LAUNCH", status: "Watching every launch" }); },
    launch,
    lookAt(el) { const r = el.getBoundingClientRect(); lookAtPoint(r.left + Math.min(r.width, 40 + (el.value?.length || 0) * 9), r.top + r.height / 2); },
    scan(q) {
      scanning = true; pupilTo = 0.55;
      const isAddr = /^0x[0-9a-fA-F]{40}$/.test(q);
      setId({ address: isAddr ? q : "", symbol: isAddr ? "" : q.replace(/^\$/, ""), cls: "…", clsColor: "", status: "Scanning…" });
      pushCode([`check ${isAddr ? short(q) : "$" + strip(q.replace(/^\$/, ""))}`, "normalise ticker", "match registry"]);
      gaze.tx = 0; gaze.ty = 0; lastPointer = performance.now(); wake();
    },
    result({ label, symbol, address, others = 0 }) {
      scanning = false; pupilTo = 1;
      const ok = label === "official", bad = label === "same_ticker" || label === "lookalike", stock = label === "stock";
      const cls = ok ? "OFFICIAL" : stock ? "OTHER TOKEN" : bad ? "NOT OFFICIAL" : label === "unknown" || label === "pending" ? "UNKNOWN" : "UNVERIFIED";
      tint = ok ? GREEN : stock ? AMBER : bad ? RED : null; tintUntil = performance.now() + 2600;
      setId({ address, symbol, cls, clsColor: ok ? GREEN : stock ? AMBER : bad ? RED : "", status: others > 0 ? `${others} other contract${others > 1 ? "s" : ""} use this ticker` : ok ? "Ready: this is the real one" : "No other contract uses it" });
      pushCode([`result ${cls.toLowerCase()}`, others ? `others ${others}` : "others 0"]);
      dirty = true; wake(); if (still) draw();
    },
    fail() { scanning = false; pupilTo = 1; setId({ cls: "—", clsColor: "", status: "Check failed, try again" }); wake(); },
  };
}
