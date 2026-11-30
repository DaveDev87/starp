// Lightweight particle field on a canvas.
// Perf notes:
//  - Typed arrays for particle state (no per-frame allocations, no GC churn).
//  - Opaque 2D context (alpha:false) lets the compositor skip blending.
//  - All dots drawn in a single path; links bucketed by opacity → ~5 stroke calls/frame.
//  - Squared-distance checks, no sqrt unless a link is actually drawn.
//  - Animation pauses when the tab is hidden; honors prefers-reduced-motion.
(() => {
  "use strict";

  const canvas = document.getElementById("bg");
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });

  // Colors come from CSS custom properties so they follow the page theme.
  let BG, DOT, LINK_RGB, LINK_ALPHA;
  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    BG = cs.getPropertyValue("--bg").trim() || "#07080d";
    DOT =
      cs.getPropertyValue("--particle").trim() || "rgba(170, 190, 255, 0.8)";
    LINK_RGB = cs.getPropertyValue("--link-rgb").trim() || "122, 162, 255";
    LINK_ALPHA = parseFloat(cs.getPropertyValue("--link-alpha")) || 0.22;
  }
  const LINK_DIST = 130;
  const LINK_DIST2 = LINK_DIST * LINK_DIST;
  const BUCKETS = 5;
  const SPEED = 18; // px per second (max)
  const MAX_PARTICLES = 140;
  const AREA_PER_PARTICLE = 11000;

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let w = 0,
    h = 0,
    n = 0;
  let px, py, vx, vy;
  let raf = 0,
    last = 0;
  const buckets = Array.from({ length: BUCKETS }, () => []);

  function init() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const target = Math.min(
      MAX_PARTICLES,
      Math.round((w * h) / AREA_PER_PARTICLE),
    );
    const oldN = n,
      ox = px,
      oy = py,
      ovx = vx,
      ovy = vy;
    n = target;
    px = new Float32Array(n);
    py = new Float32Array(n);
    vx = new Float32Array(n);
    vy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (i < oldN) {
        // keep existing particles on resize
        px[i] = ox[i] % w;
        py[i] = oy[i] % h;
        vx[i] = ovx[i];
        vy[i] = ovy[i];
      } else {
        px[i] = Math.random() * w;
        py[i] = Math.random() * h;
        const a = Math.random() * Math.PI * 2;
        const s = (0.3 + Math.random() * 0.7) * SPEED;
        vx[i] = Math.cos(a) * s;
        vy[i] = Math.sin(a) * s;
      }
    }
  }

  function step(dt) {
    for (let i = 0; i < n; i++) {
      let x = px[i] + vx[i] * dt;
      let y = py[i] + vy[i] * dt;
      if (x < 0) {
        x = -x;
        vx[i] = -vx[i];
      } else if (x > w) {
        x = 2 * w - x;
        vx[i] = -vx[i];
      }
      if (y < 0) {
        y = -y;
        vy[i] = -vy[i];
      } else if (y > h) {
        y = 2 * h - y;
        vy[i] = -vy[i];
      }
      px[i] = x;
      py[i] = y;
    }
  }

  function draw() {
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, w, h);

    // Links, grouped into opacity buckets to minimize state changes.
    for (let b = 0; b < BUCKETS; b++) buckets[b].length = 0;
    for (let i = 0; i < n; i++) {
      const xi = px[i],
        yi = py[i];
      for (let j = i + 1; j < n; j++) {
        const dx = xi - px[j];
        if (dx > LINK_DIST || dx < -LINK_DIST) continue;
        const dy = yi - py[j];
        const d2 = dx * dx + dy * dy;
        if (d2 < LINK_DIST2) {
          const b = Math.min(
            BUCKETS - 1,
            ((1 - Math.sqrt(d2) / LINK_DIST) * BUCKETS) | 0,
          );
          buckets[b].push(i, j);
        }
      }
    }
    ctx.lineWidth = 1;
    for (let b = 0; b < BUCKETS; b++) {
      const list = buckets[b];
      if (!list.length) continue;
      ctx.strokeStyle = `rgba(${LINK_RGB}, ${((b + 1) / BUCKETS) * LINK_ALPHA})`;
      ctx.beginPath();
      for (let k = 0; k < list.length; k += 2) {
        const i = list[k],
          j = list[k + 1];
        ctx.moveTo(px[i], py[i]);
        ctx.lineTo(px[j], py[j]);
      }
      ctx.stroke();
    }

    // Dots, one path.
    ctx.fillStyle = DOT;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      ctx.rect(px[i] - 1, py[i] - 1, 2, 2);
    }
    ctx.fill();
  }

  function frame(t) {
    const dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
    last = t;
    step(dt);
    draw();
    raf = requestAnimationFrame(frame);
  }

  function start() {
    if (raf || reduceMotion) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  let resizeTimer = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        init();
        draw();
      }, 100);
    },
    { passive: true },
  );

  document.addEventListener("visibilitychange", () => {
    document.hidden ? stop() : start();
  });

  const retheme = () => {
    readTheme();
    draw();
  };
  matchMedia("(prefers-color-scheme: light)").addEventListener(
    "change",
    retheme,
  );
  if (window.Starp)
    Starp.onSettings((s, prev) => {
      if (s.theme !== prev.theme) retheme();
    });

  readTheme();
  init();
  draw();
  start();
})();
