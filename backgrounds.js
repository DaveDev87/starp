// Animated page backgrounds on a single shared canvas.
//
// One engine owns the canvas, the frame loop, resizing and pausing;
// each scene only knows how to size itself and draw a frame. Only the active
// scene is ever built, so unused backgrounds cost nothing.
//
// Perf notes (all scenes):
//  - Typed arrays / preallocated pools: no per-frame allocations, no GC churn.
//  - Opaque 2D context (alpha:false) lets the compositor skip blending.
//  - Strokes and fills are batched into a handful of opacity buckets, so a
//    frame is a few draw calls no matter how many elements are on screen.
//  - Per-scene frame caps and backing-store scale (soft scenes render at a
//    fraction of the resolution and let the GPU upscale them).
//  - The loop stops when the tab is hidden; prefers-reduced-motion renders a
//    single still frame.
(() => {
  "use strict";

  const canvas = document.getElementById("bg");
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  const TAU = Math.PI * 2;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Colors come from the --scene-* CSS custom properties. The background is
  // always dark, independent of the page theme (which only styles the UI).
  const theme = {};
  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    theme.bg = v("--scene-bg", "#07080d");
    theme.dot = v("--scene-particle", "rgba(170, 190, 255, 0.8)");
    theme.linkRgb = v("--scene-link-rgb", "122, 162, 255");
    theme.linkAlpha = parseFloat(v("--scene-link-alpha", "0.22")) || 0.22;
    theme.starRgb = v("--scene-star-rgb", "225, 232, 255");
    // Same color, fully transparent: gradients that fade to "transparent"
    // would otherwise blend through black and leave a gray band.
    ctx.fillStyle = theme.bg; // normalizes any CSS color to #rrggbb
    const hex = /^#([0-9a-f]{6})$/i.exec(ctx.fillStyle);
    const n = hex ? parseInt(hex[1], 16) : 0;
    theme.bgClear = `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, 0)`;
  }

  // Shared helper: N reusable flat arrays used as opacity buckets.
  const makeBuckets = (n) => Array.from({ length: n }, () => []);
  const clearBuckets = (b) => {
    for (let i = 0; i < b.length; i++) b[i].length = 0;
  };

  // ---------------------------------------------------------------------------
  // Particles (default): drifting dots linked by proximity.
  // ---------------------------------------------------------------------------
  function Particles() {
    const LINK_DIST = 130;
    const LINK_DIST2 = LINK_DIST * LINK_DIST;
    const BUCKETS = 5;
    const SPEED = 18; // px per second (max)
    const MAX = 140;
    const AREA_PER = 11000;
    const buckets = makeBuckets(BUCKETS);
    let w = 0,
      h = 0,
      n = 0,
      px,
      py,
      vx,
      vy;

    return {
      resize(W, H) {
        w = W;
        h = H;
        const oldN = n,
          ox = px,
          oy = py,
          ovx = vx,
          ovy = vy;
        n = Math.min(MAX, Math.round((w * h) / AREA_PER));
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
            const a = Math.random() * TAU;
            const s = (0.3 + Math.random() * 0.7) * SPEED;
            vx[i] = Math.cos(a) * s;
            vy[i] = Math.sin(a) * s;
          }
        }
      },

      draw(t, dt) {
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

        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);

        // Links, grouped into opacity buckets to minimize state changes.
        clearBuckets(buckets);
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
          ctx.strokeStyle = `rgba(${theme.linkRgb}, ${((b + 1) / BUCKETS) * theme.linkAlpha})`;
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
        ctx.fillStyle = theme.dot;
        ctx.beginPath();
        for (let i = 0; i < n; i++) ctx.rect(px[i] - 1, py[i] - 1, 2, 2);
        ctx.fill();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Space: a still star field where a share of stars twinkle, plus the odd
  // shooting star. Static stars and nebula are pre-rendered once per resize.
  // ---------------------------------------------------------------------------
  function Space() {
    const MAX = 900;
    const AREA_PER = 1800;
    const TWINKLE_SHARE = 0.35;
    const BUCKETS = 8;
    const buckets = makeBuckets(BUCKETS);
    const layer = document.createElement("canvas");
    const lctx = layer.getContext("2d", { alpha: false });
    let w = 0,
      h = 0,
      tn = 0; // twinkling star count
    let tx, ty, ts, tb, tf, tp; // twinkler position, size, base alpha, freq, phase
    // Shooting star state.
    let mx = 0,
      my = 0,
      mvx = 0,
      mvy = 0,
      mAge = -1,
      nextMeteor = 3 + Math.random() * 5;
    const M_LIFE = 0.9;
    // Seeded RNG for the pre-rendered layer, so a re-render (resize) draws the
    // same sky instead of shuffling the stars.
    const seed = (Math.random() * 2 ** 32) >>> 0;
    let rs = seed;
    const rand = () => {
      rs = (rs + 0x6d2b79f5) | 0;
      let x = Math.imul(rs ^ (rs >>> 15), 1 | rs);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };

    function renderLayer(dpr) {
      layer.width = Math.round(w * dpr);
      layer.height = Math.round(h * dpr);
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rs = seed;
      lctx.fillStyle = theme.bg;
      lctx.fillRect(0, 0, w, h);

      // Faint nebula glow.
      const tints = ["90, 110, 220", "140, 90, 210"];
      const glowA = 0.09;
      for (let i = 0; i < 3; i++) {
        const cx = w * (0.15 + rand() * 0.7);
        const cy = h * (0.15 + rand() * 0.7);
        const r = Math.max(w, h) * (0.25 + rand() * 0.25);
        const g = lctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, `rgba(${tints[i % 2]}, ${glowA})`);
        g.addColorStop(1, `rgba(${tints[i % 2]}, 0)`);
        lctx.fillStyle = g;
        lctx.fillRect(0, 0, w, h);
      }

      // Static stars, bucketed by brightness.
      const total = Math.min(MAX, Math.round((w * h) / AREA_PER));
      const still = total - tn;
      clearBuckets(buckets);
      for (let i = 0; i < still; i++) {
        const a = rand() ** 2.2; // mostly faint
        const b = Math.min(BUCKETS - 1, (a * BUCKETS) | 0);
        const s = a > 0.75 ? 1.6 : a > 0.35 ? 1.2 : 0.9;
        buckets[b].push(rand() * w, rand() * h, s);
      }
      for (let b = 0; b < BUCKETS; b++) {
        const list = buckets[b];
        if (!list.length) continue;
        lctx.fillStyle = `rgba(${theme.starRgb}, ${0.15 + ((b + 1) / BUCKETS) * 0.75})`;
        lctx.beginPath();
        for (let k = 0; k < list.length; k += 3) {
          const s = list[k + 2];
          lctx.rect(list[k] - s / 2, list[k + 1] - s / 2, s, s);
        }
        lctx.fill();
      }
    }

    function launchMeteor() {
      const dir = Math.random() < 0.5 ? -1 : 1;
      const ang = (0.18 + Math.random() * 0.25) * Math.PI; // downward slant
      const speed = 700 + Math.random() * 400;
      mx = w * (0.15 + Math.random() * 0.7);
      my = h * Math.random() * 0.4;
      mvx = Math.cos(ang) * speed * dir;
      mvy = Math.sin(ang) * speed;
      mAge = 0;
    }

    return {
      // Twinkling is slow: 30fps is plenty, except while a meteor streaks by.
      get fps() {
        return mAge >= 0 ? 0 : 30;
      },

      resize(W, H, dpr) {
        w = W;
        h = H;
        const total = Math.min(MAX, Math.round((w * h) / AREA_PER));
        tn = Math.round(total * TWINKLE_SHARE);
        tx = new Float32Array(tn);
        ty = new Float32Array(tn);
        ts = new Float32Array(tn);
        tb = new Float32Array(tn);
        tf = new Float32Array(tn);
        tp = new Float32Array(tn);
        for (let i = 0; i < tn; i++) {
          tx[i] = Math.random() * w;
          ty[i] = Math.random() * h;
          const big = Math.random() < 0.12;
          ts[i] = big ? 2 : 1.3;
          tb[i] = big ? 1 : 0.5 + Math.random() * 0.5;
          tf[i] = 0.6 + Math.random() * 2.2; // rad/s
          tp[i] = Math.random() * TAU;
        }
        renderLayer(dpr);
      },

      draw(t, dt) {
        ctx.drawImage(layer, 0, 0, w, h);

        clearBuckets(buckets);
        for (let i = 0; i < tn; i++) {
          const s = 0.5 + 0.5 * Math.sin(t * tf[i] + tp[i]);
          const a = tb[i] * (0.08 + 0.92 * s * s * s); // long dim, short peaks
          const b = Math.min(BUCKETS - 1, (a * BUCKETS) | 0);
          buckets[b].push(i);
        }
        for (let b = 1; b < BUCKETS; b++) {
          const list = buckets[b];
          if (!list.length) continue;
          ctx.fillStyle = `rgba(${theme.starRgb}, ${(b + 1) / BUCKETS})`;
          ctx.beginPath();
          for (let k = 0; k < list.length; k++) {
            const i = list[k],
              x = tx[i],
              y = ty[i],
              s = ts[i];
            ctx.rect(x - s / 2, y - s / 2, s, s);
            // Brightest big stars flare into a small cross.
            if (s > 1.5 && b >= BUCKETS - 2) {
              ctx.rect(x - 4, y - 0.4, 8, 0.8);
              ctx.rect(x - 0.4, y - 4, 0.8, 8);
            }
          }
          ctx.fill();
        }

        // Shooting star.
        if (mAge < 0) {
          nextMeteor -= dt;
          if (nextMeteor <= 0 && !reduceMotion) launchMeteor();
        }
        if (mAge >= 0) {
          mAge += dt;
          mx += mvx * dt;
          my += mvy * dt;
          if (mAge >= M_LIFE) {
            mAge = -1;
            nextMeteor = 5 + Math.random() * 9;
          } else {
            const fade = Math.sin((mAge / M_LIFE) * Math.PI);
            const len = 0.12; // tail length in seconds of travel
            const ex = mx - mvx * len,
              ey = my - mvy * len;
            const g = ctx.createLinearGradient(mx, my, ex, ey);
            g.addColorStop(0, `rgba(${theme.starRgb}, ${0.9 * fade})`);
            g.addColorStop(1, `rgba(${theme.starRgb}, 0)`);
            ctx.strokeStyle = g;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(mx, my);
            ctx.lineTo(ex, ey);
            ctx.stroke();
          }
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Orbs: large soft glowing orbs drifting through the dark, textured with
  // dust. The orbs are drawn to their own layer and a static dust pattern is
  // cut into that layer only, so the background between orbs stays clean.
  // Floating dust motes likewise only show where they catch an orb's light.
  // Orbs are pre-rendered sprites (one per color) and the dust is a tiled
  // pattern, so a frame is a handful of drawImage calls plus a few fills.
  // ---------------------------------------------------------------------------
  function Orbs() {
    const COUNT = 7;
    const PALETTE = [
      "110, 140, 255",
      "170, 110, 255",
      "70, 190, 255",
      "255, 120, 200",
    ];
    const SPRITE = 256;
    const MOTES_MAX = 160;
    const MOTE_AREA = 9000;
    const BUCKETS = 6;
    const buckets = makeBuckets(BUCKETS);

    // Per orb: x/y drift speeds and phases, base radius, pulse speed/phase,
    // color index.
    const P = new Float32Array(COUNT * 8);
    for (let i = 0; i < COUNT; i++) {
      const o = i * 8;
      P[o] = 0.015 + Math.random() * 0.03;
      P[o + 1] = Math.random() * TAU;
      P[o + 2] = 0.012 + Math.random() * 0.028;
      P[o + 3] = Math.random() * TAU;
      P[o + 4] = 0.1 + Math.random() * 0.22; // radius, fraction of min side
      P[o + 5] = 0.15 + Math.random() * 0.25; // pulse speed (rad/s)
      P[o + 6] = Math.random() * TAU;
      P[o + 7] = i % PALETTE.length;
    }

    let w = 0,
      h = 0,
      m = 0,
      sprites = [],
      grainCut = null, // dark dust: erases bits of orb light
      grainGlint = null, // bright specks, drawn only on top of orb light
      vignette = null,
      n = 0,
      dx,
      dy,
      dz, // mote depth: size, speed and brightness
      dp; // mote wobble phase
    const layer = document.createElement("canvas");
    const lctx = layer.getContext("2d");
    const ox = new Float32Array(COUNT),
      oy = new Float32Array(COUNT),
      orr = new Float32Array(COUNT);

    function buildSprites() {
      const palette = PALETTE;
      const peak = 0.5;
      sprites = palette.map((c) => {
        const s = document.createElement("canvas");
        s.width = s.height = SPRITE;
        const sc = s.getContext("2d");
        const r = SPRITE / 2;
        const g = sc.createRadialGradient(r, r, 0, r, r, r);
        // Roughly gaussian falloff: a bright core melting into a wide halo.
        g.addColorStop(0, `rgba(${c}, ${peak})`);
        g.addColorStop(0.18, `rgba(${c}, ${peak * 0.78})`);
        g.addColorStop(0.4, `rgba(${c}, ${peak * 0.38})`);
        g.addColorStop(0.65, `rgba(${c}, ${peak * 0.12})`);
        g.addColorStop(1, `rgba(${c}, 0)`);
        sc.fillStyle = g;
        sc.fillRect(0, 0, SPRITE, SPRITE);
        return s;
      });
    }

    function grainTile(fill) {
      const T = 192;
      const tile = document.createElement("canvas");
      tile.width = tile.height = T;
      const tc = tile.getContext("2d");
      const img = tc.createImageData(T, T);
      fill(img.data);
      tc.putImageData(img, 0, 0);
      return lctx.createPattern(tile, "repeat");
    }

    function buildGrain() {
      // Erase mask: mostly light speckle, a few denser clumps of dust.
      grainCut = grainTile((d) => {
        for (let i = 0; i < d.length; i += 4) {
          const r = Math.random();
          d[i + 3] = r * r * 150;
        }
      });
      // Sparse specks of lit dust.
      grainGlint = grainTile((d) => {
        for (let i = 0; i < d.length; i += 4) {
          if (Math.random() > 0.012) continue;
          d[i] = d[i + 1] = d[i + 2] = 255;
          d[i + 3] = 90 + Math.random() * 165;
        }
      });
    }

    function build() {
      buildSprites();
      buildGrain();
      vignette = ctx.createRadialGradient(
        w / 2,
        h / 2,
        m * 0.3,
        w / 2,
        h / 2,
        Math.hypot(w, h) / 2,
      );
      vignette.addColorStop(0, theme.bgClear);
      vignette.addColorStop(1, theme.bg);
    }

    return {
      // Everything drifts slowly: 30fps is indistinguishable here.
      fps: 30,

      resize(W, H) {
        w = W;
        h = H;
        m = Math.min(w, h);
        layer.width = canvas.width;
        layer.height = canvas.height;
        lctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);
        const oldN = n,
          ax = dx,
          ay = dy,
          az = dz,
          ap = dp;
        n = Math.min(MOTES_MAX, Math.round((w * h) / MOTE_AREA));
        dx = new Float32Array(n);
        dy = new Float32Array(n);
        dz = new Float32Array(n);
        dp = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          if (i < oldN) {
            dx[i] = ax[i] % w;
            dy[i] = ay[i] % h;
            dz[i] = az[i];
            dp[i] = ap[i];
          } else {
            dx[i] = Math.random() * w;
            dy[i] = Math.random() * h;
            dz[i] = 0.25 + Math.random() ** 2 * 0.75;
            dp[i] = Math.random() * TAU;
          }
        }
        build();
      },

      draw(t, dt) {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);

        // Orbs on their own layer, with additive glow.
        lctx.globalCompositeOperation = "source-over";
        lctx.clearRect(0, 0, w, h);
        lctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < COUNT; i++) {
          const o = i * 8;
          const x = w * (0.5 + 0.45 * Math.sin(t * P[o] + P[o + 1]));
          const y = h * (0.5 + 0.45 * Math.sin(t * P[o + 2] + P[o + 3]));
          const r =
            m * P[o + 4] * (1 + 0.12 * Math.sin(t * P[o + 5] + P[o + 6]));
          ox[i] = x;
          oy[i] = y;
          orr[i] = r;
          lctx.drawImage(sprites[P[o + 7]], x - r, y - r, r * 2, r * 2);
        }
        // Dust texture, confined to the orbs: punch speckled holes in their
        // light, then sprinkle bright specks only where light remains.
        lctx.globalCompositeOperation = "destination-out";
        lctx.fillStyle = grainCut;
        lctx.fillRect(0, 0, w, h);
        lctx.globalCompositeOperation = "source-atop";
        lctx.fillStyle = grainGlint;
        lctx.fillRect(0, 0, w, h);

        ctx.globalCompositeOperation = "lighter";
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(layer, 0, 0);
        ctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);
        ctx.globalCompositeOperation = "source-over";

        // Dust motes: drift up slowly with a lazy sideways wobble, nearer
        // (bigger) motes move faster. Only motes inside an orb's light show.
        clearBuckets(buckets);
        for (let i = 0; i < n; i++) {
          const z = dz[i];
          let y = dy[i] - (4 + z * 14) * dt;
          if (y < -4) {
            y = h + 4;
            dx[i] = Math.random() * w;
          }
          dy[i] = y;
          const x = dx[i] + Math.sin(t * (0.2 + z * 0.3) + dp[i]) * 12 * z;
          let lit = 0;
          for (let k = 0; k < COUNT; k++) {
            const ex = x - ox[k],
              ey = y - oy[k],
              rr = orr[k];
            const d2 = (ex * ex + ey * ey) / (rr * rr);
            if (d2 < 1) lit += 1 - d2;
          }
          const a = Math.min(1, z * Math.min(lit, 1.2) * 0.9);
          if (a < 1 / BUCKETS) continue;
          const b = Math.min(BUCKETS - 1, (a * BUCKETS) | 0);
          buckets[b].push(x, y, 0.6 + z * 1.4);
        }
        for (let b = 0; b < BUCKETS; b++) {
          const list = buckets[b];
          if (!list.length) continue;
          ctx.fillStyle = `rgba(${theme.starRgb}, ${(b + 1) / BUCKETS})`;
          ctx.beginPath();
          for (let k = 0; k < list.length; k += 3) {
            const s = list[k + 2];
            ctx.rect(list[k] - s / 2, list[k + 1] - s / 2, s, s);
          }
          ctx.fill();
        }

        ctx.fillStyle = vignette;
        ctx.fillRect(0, 0, w, h);
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Circuit: a dark board of copper traces where pulses of electricity
  // occasionally run along a path and flash the pad at its end. Traces are
  // routed once per resize on a grid (45° turns, no crossings) and the board
  // is pre-rendered, so a frame is one blit plus a few strokes per pulse.
  // ---------------------------------------------------------------------------
  function Circuit() {
    const G = 18; // grid pitch, px
    const DIRS = [1, 0, 1, 1, 0, 1, -1, 1, -1, 0, -1, -1, 0, -1, 1, -1];
    const SPARK = "130, 220, 255";
    const SEGS = 5; // tail fade steps
    const TAIL_STYLE = Array.from(
      { length: SEGS },
      (_, j) => `rgba(${SPARK}, ${(((j + 1) / SEGS) * 0.9).toFixed(3)})`,
    );
    const HALO_STYLE = `rgba(${SPARK}, 0.1)`;
    const board = document.createElement("canvas");
    const bctx = board.getContext("2d", { alpha: false });
    const glow = document.createElement("canvas");
    {
      const S = 64,
        r = S / 2;
      glow.width = glow.height = S;
      const gc = glow.getContext("2d");
      const g = gc.createRadialGradient(r, r, 0, r, r, r);
      g.addColorStop(0, "rgba(235, 250, 255, 0.95)");
      g.addColorStop(0.15, `rgba(${SPARK}, 0.6)`);
      g.addColorStop(0.45, `rgba(${SPARK}, 0.14)`);
      g.addColorStop(1, `rgba(${SPARK}, 0)`);
      gc.fillStyle = g;
      gc.fillRect(0, 0, S, S);
    }

    // A trace is { pts: [x0, y0, x1, y1, ...] at its corners, cum: distance
    // to each corner, len }. Pulses are a fixed pool.
    let w = 0,
      h = 0,
      traces = [],
      long = [],
      maxPulses = 0,
      spawnIn = 0;
    const pulses = Array.from({ length: 10 }, () => ({
      on: false,
      tr: null,
      s: 0,
      v: 0,
      tail: 0,
      rev: false,
    }));

    function route() {
      const cols = Math.ceil(w / G) + 2,
        rows = Math.ceil(h / G) + 2;
      const ox = (w - (cols - 1) * G) / 2,
        oy = (h - (rows - 1) * G) / 2;
      // Occupancy at twice the grid resolution: cells at even coordinates,
      // segment midpoints at odd ones. Two crossing diagonals share a
      // midpoint, so marking midpoints also prevents X-crossings.
      const GW = cols * 2 - 1,
        GH = rows * 2 - 1;
      const occ = new Uint8Array(GW * GH);
      const used = (x, y) =>
        x < 0 || y < 0 || x >= GW || y >= GH || occ[y * GW + x] === 1;
      const mark = (x, y) => {
        occ[y * GW + x] = 1;
      };
      traces = [];
      const chips = [];
      const starts = [];

      // Chips: dark packages with pins along their long sides.
      const nChips = Math.max(1, Math.min(5, Math.round((w * h) / 380000)));
      for (let c = 0, tries = 0; c < nChips && tries < 60; tries++) {
        const cw = 4 + ((Math.random() * 6) | 0),
          ch = 3 + ((Math.random() * 4) | 0);
        const cx = 3 + ((Math.random() * (cols - cw - 6)) | 0),
          cy = 3 + ((Math.random() * (rows - ch - 6)) | 0);
        let free = true;
        for (let y = (cy - 2) * 2; y <= (cy + ch + 2) * 2 && free; y++)
          for (let x = (cx - 2) * 2; x <= (cx + cw + 2) * 2; x++)
            if (used(x, y)) {
              free = false;
              break;
            }
        if (!free) continue;
        for (let y = cy * 2; y <= (cy + ch) * 2; y++)
          for (let x = cx * 2; x <= (cx + cw) * 2; x++) mark(x, y);
        chips.push(cx, cy, cw, ch);
        for (let x = cx + 1; x < cx + cw; x++) {
          starts.push(x, cy - 1, 6, x, cy + ch + 1, 2);
        }
        if (ch > 3)
          for (let y = cy + 1; y < cy + ch; y++)
            starts.push(cx - 1, y, 4, cx + cw + 1, y, 0);
        c++;
      }

      function walk(x, y, d, fromChip) {
        if (used(x * 2, y * 2)) return;
        mark(x * 2, y * 2);
        const pts = [x, y];
        const target = 3 + Math.random() * 28;
        let steps = 0,
          straight = 0;
        while (steps < target) {
          let nd = d;
          if (straight >= 2) {
            // Leave diagonals soon; turn off straights now and then.
            if (d & 1) {
              if (Math.random() < 0.45)
                nd = (d + (Math.random() < 0.5 ? 1 : 7)) & 7;
            } else if (Math.random() < 0.14) {
              nd = (d + (Math.random() < 0.5 ? 1 : 7)) & 7;
            }
          }
          let ok = false;
          for (let k = 0; k < 3; k++) {
            const td = k === 0 ? nd : (d + (k === 1 ? 1 : 7)) & 7;
            if (k > 0 && straight < 1) break;
            const dx = DIRS[td * 2],
              dy = DIRS[td * 2 + 1];
            if (
              used(x * 2 + dx, y * 2 + dy) ||
              used((x + dx) * 2, (y + dy) * 2)
            )
              continue;
            if (td !== d) {
              pts.push(x, y);
              straight = 0;
            }
            d = td;
            mark(x * 2 + dx, y * 2 + dy);
            x += dx;
            y += dy;
            mark(x * 2, y * 2);
            ok = true;
            break;
          }
          if (!ok) break;
          steps++;
          straight++;
        }
        if (steps < 2) return;
        pts.push(x, y);
        // Grid -> pixels, dropping repeated corners.
        const px = [],
          cum = [0];
        for (let i = 0; i < pts.length; i += 2) {
          const X = ox + pts[i] * G,
            Y = oy + pts[i + 1] * G;
          const n = px.length;
          if (n && px[n - 2] === X && px[n - 1] === Y) continue;
          if (n)
            cum.push(
              cum[cum.length - 1] + Math.hypot(X - px[n - 2], Y - px[n - 1]),
            );
          px.push(X, Y);
        }
        traces.push({ pts: px, cum, len: cum[cum.length - 1], fromChip });
      }

      for (let i = 0; i < starts.length; i += 3)
        if (Math.random() < 0.75)
          walk(starts[i], starts[i + 1], starts[i + 2], true);
      const attempts = (cols * rows) / 5;
      for (let i = 0; i < attempts; i++)
        walk(
          (Math.random() * cols) | 0,
          (Math.random() * rows) | 0,
          ((Math.random() * 4) | 0) * 2,
          false,
        );
      long = traces.filter((t) => t.len > G * 7);
      return { chips, ox, oy };
    }

    function paint({ chips, ox, oy }) {
      const b = bctx;
      b.setTransform(dprScale, 0, 0, dprScale, 0, 0);
      b.fillStyle = theme.bg;
      b.fillRect(0, 0, w, h);
      // Faint green-teal tint of solder mask.
      b.fillStyle = "rgba(14, 40, 38, 0.35)";
      b.fillRect(0, 0, w, h);
      b.lineJoin = b.lineCap = "round";

      b.beginPath();
      for (const t of traces) {
        const p = t.pts;
        b.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) b.lineTo(p[i], p[i + 1]);
      }
      b.strokeStyle = "rgba(60, 130, 130, 0.16)";
      b.lineWidth = 4;
      b.stroke();
      b.strokeStyle = "rgba(100, 170, 175, 0.26)";
      b.lineWidth = 1.4;
      b.stroke();

      // Pads with drill holes at trace ends (chip ends get pins instead).
      b.beginPath();
      const holes = [];
      for (const t of traces) {
        const p = t.pts,
          n = p.length;
        if (!t.fromChip) {
          b.moveTo(p[0] + 3.2, p[1]);
          b.arc(p[0], p[1], 3.2, 0, TAU);
          holes.push(p[0], p[1]);
        }
        b.moveTo(p[n - 2] + 3.2, p[n - 1]);
        b.arc(p[n - 2], p[n - 1], 3.2, 0, TAU);
        holes.push(p[n - 2], p[n - 1]);
      }
      b.fillStyle = "rgba(110, 175, 180, 0.32)";
      b.fill();
      b.beginPath();
      for (let i = 0; i < holes.length; i += 2) {
        b.moveTo(holes[i] + 1.3, holes[i + 1]);
        b.arc(holes[i], holes[i + 1], 1.3, 0, TAU);
      }
      b.fillStyle = theme.bg;
      b.fill();

      for (let i = 0; i < chips.length; i += 4) {
        const x = ox + chips[i] * G - G * 0.35,
          y = oy + chips[i + 1] * G - G * 0.35,
          cw = chips[i + 2] * G + G * 0.7,
          ch = chips[i + 3] * G + G * 0.7;
        // Pins: short stubs from the body to the first grid cell outside.
        b.fillStyle = "rgba(120, 180, 185, 0.35)";
        for (let gx = chips[i] + 1; gx < chips[i] + chips[i + 2]; gx++) {
          const px = ox + gx * G;
          b.fillRect(px - 2, y - G * 0.65, 4, G * 0.65);
          b.fillRect(px - 2, y + ch, 4, G * 0.65);
        }
        if (chips[i + 3] > 3)
          for (
            let gy = chips[i + 1] + 1;
            gy < chips[i + 1] + chips[i + 3];
            gy++
          ) {
            const py = oy + gy * G;
            b.fillRect(x - G * 0.65, py - 2, G * 0.65, 4);
            b.fillRect(x + cw, py - 2, G * 0.65, 4);
          }
        b.fillStyle = "#0b0e14";
        b.beginPath();
        b.roundRect(x, y, cw, ch, 3);
        b.fill();
        b.strokeStyle = "rgba(120, 150, 170, 0.22)";
        b.lineWidth = 1;
        b.stroke();
        // Pin-1 dimple.
        b.fillStyle = "rgba(120, 150, 170, 0.18)";
        b.beginPath();
        b.arc(x + 7, y + 7, 2.2, 0, TAU);
        b.fill();
      }

      const v = b.createRadialGradient(
        w / 2,
        h / 2,
        Math.min(w, h) * 0.3,
        w / 2,
        h / 2,
        Math.hypot(w, h) / 2,
      );
      v.addColorStop(0, theme.bgClear);
      v.addColorStop(1, theme.bg);
      b.fillStyle = v;
      b.fillRect(0, 0, w, h);
    }

    function spawn(p, progress) {
      if (!long.length) return;
      p.on = true;
      p.tr = long[(Math.random() * long.length) | 0];
      p.v = 160 + Math.random() * 220;
      p.tail = 50 + Math.random() * 70;
      p.rev = Math.random() < 0.5;
      p.s = progress ? Math.random() * p.tr.len : 0;
    }

    // Trace point at distance d (in the trace's own direction).
    let qx = 0,
      qy = 0,
      qi = 0;
    function at(tr, d) {
      const c = tr.cum,
        p = tr.pts;
      let i = 1;
      while (i < c.length - 1 && c[i] < d) i++;
      const f = (d - c[i - 1]) / (c[i] - c[i - 1] || 1);
      qx = p[i * 2 - 2] + (p[i * 2] - p[i * 2 - 2]) * f;
      qy = p[i * 2 - 1] + (p[i * 2 + 1] - p[i * 2 - 1]) * f;
      qi = i;
    }
    // Adds the stretch of trace between distances a < b to the current path.
    function span(tr, a, b) {
      at(tr, a);
      ctx.moveTo(qx, qy);
      const first = qi;
      at(tr, b);
      for (let i = first; i < qi; i++)
        ctx.lineTo(tr.pts[i * 2], tr.pts[i * 2 + 1]);
      ctx.lineTo(qx, qy);
    }
    // Same, with a and b measured along the pulse's direction of travel.
    function pspan(p, a, b) {
      if (p.rev) span(p.tr, p.tr.len - b, p.tr.len - a);
      else span(p.tr, a, b);
    }

    return {
      resize(W, H) {
        w = W;
        h = H;
        board.width = canvas.width;
        board.height = canvas.height;
        paint(route());
        maxPulses = Math.max(
          3,
          Math.min(pulses.length, Math.round((w * h) / 260000)),
        );
        // Start mid-flight, so the first frame (and a reduced-motion still)
        // already shows some current.
        for (let i = 0; i < pulses.length; i++) {
          pulses[i].on = false;
          if (i < 3) spawn(pulses[i], true);
        }
        spawnIn = 0.5;
      },

      draw(t, dt) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(board, 0, 0);
        ctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);

        spawnIn -= dt;
        if (spawnIn <= 0) {
          let active = 0;
          for (const p of pulses) active += p.on ? 1 : 0;
          if (active < maxPulses) {
            const free = pulses.find((p) => !p.on);
            spawn(free, false);
            // Occasionally a second pulse right behind the first.
            if (Math.random() < 0.25 && active + 1 < maxPulses) {
              const next = pulses.find((p) => !p.on);
              if (next) {
                Object.assign(next, free);
                next.s = -free.tail * (0.6 + Math.random());
              }
            }
          }
          spawnIn = 0.25 + Math.random() * 1.1;
        }

        ctx.globalCompositeOperation = "lighter";
        ctx.lineJoin = ctx.lineCap = "round";
        for (const p of pulses) {
          if (!p.on) continue;
          p.s += p.v * dt;
          const len = p.tr.len;
          if (p.s - p.tail >= len) {
            p.on = false;
            continue;
          }
          const head = Math.min(p.s, len),
            tail0 = Math.max(0, p.s - p.tail);
          if (head <= 0) continue;
          // Soft halo around the whole tail, then a tail brightening toward
          // the head.
          ctx.beginPath();
          pspan(p, tail0, head);
          ctx.strokeStyle = HALO_STYLE;
          ctx.lineWidth = 7;
          ctx.stroke();
          ctx.lineWidth = 1.8;
          const step = p.tail / SEGS;
          for (let j = 0; j < SEGS; j++) {
            const a = Math.max(tail0, p.s - p.tail + step * j),
              b = Math.min(head, p.s - p.tail + step * (j + 1));
            if (b <= a) continue;
            ctx.beginPath();
            pspan(p, a, b);
            ctx.strokeStyle = TAIL_STYLE[j];
            ctx.stroke();
          }
          // Spark at the head; once it arrives, the end pad flashes and fades
          // as the tail drains into it.
          const k = p.s <= len ? 1 : 1 - (p.s - len) / p.tail;
          const r = p.s <= len ? 9 : 9 + 10 * (1 - k);
          at(p.tr, p.rev ? len - head : head);
          ctx.globalAlpha = k;
          ctx.drawImage(glow, qx - r, qy - r, r * 2, r * 2);
          ctx.globalAlpha = 1;
        }
        ctx.globalCompositeOperation = "source-over";
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Waves: an ocean surface made of dust, seen in perspective. A jittered
  // field of motes is lifted by a few directional swells; crests catch the
  // light and the field fades into a faint horizon glow.
  // ---------------------------------------------------------------------------
  function Waves() {
    const ROWS = 70;
    const Z_NEAR = 1,
      Z_FAR = 14;
    const HORIZON = 0.4; // screen fraction
    const BUCKETS = 7;
    const DUST = "150, 200, 255";
    // Swells: amplitude, wavenumber, direction (rad), angular speed.
    const SWELLS = [
      [0.16, 1.5, 0.25, 0.75],
      [0.07, 2.7, -0.5, 1.15],
      [0.035, 4.6, 1.1, 1.7],
    ];
    const AMP = SWELLS.reduce((s, w) => s + w[0], 0);
    const SW = new Float32Array(SWELLS.length * 4);
    SWELLS.forEach((s, i) => {
      SW[i * 4] = s[0];
      SW[i * 4 + 1] = s[1] * Math.cos(s[2]);
      SW[i * 4 + 2] = s[1] * Math.sin(s[2]);
      SW[i * 4 + 3] = s[3];
    });
    const styles = Array.from(
      { length: BUCKETS },
      (_, b) => `rgba(${DUST}, ${((b + 1) / BUCKETS).toFixed(3)})`,
    );
    const buckets = makeBuckets(BUCKETS);

    let w = 0,
      h = 0,
      cols = 0,
      n = 0,
      f = 0, // focal length * camera height, px
      hy = 0, // horizon y
      mu, // screen x offset, fraction of half width
      mz, // depth
      mfade, // depth fade (0..1)
      mphase, // twinkle phase
      glowGrad = null;

    return {
      fps: 30,

      resize(W, H) {
        w = W;
        h = H;
        hy = h * HORIZON;
        // The nearest row (z = 1, flat water) sits just below the screen.
        f = (h * 1.04 - hy) * Z_NEAR;
        cols = Math.max(70, Math.min(170, Math.round(w / 11)));
        n = cols * ROWS;
        mu = new Float32Array(n);
        mz = new Float32Array(n);
        mfade = new Float32Array(n);
        mphase = new Float32Array(n);
        const ratio = Z_FAR / Z_NEAR;
        for (let r = 0, i = 0; r < ROWS; r++) {
          for (let c = 0; c < cols; c++, i++) {
            // Jitter by up to a cell, so the grid reads as loose dust.
            const rr = Math.min(ROWS - 1, Math.max(0, r + Math.random() - 0.5));
            const z = Z_NEAR * ratio ** (rr / (ROWS - 1));
            mz[i] = z;
            mu[i] = ((c + Math.random()) / cols) * 2.3 - 1.15;
            const d = rr / (ROWS - 1);
            mfade[i] = (1 - d) ** 0.9;
            mphase[i] = Math.random() * TAU;
          }
        }
        glowGrad = ctx.createLinearGradient(0, hy - h * 0.18, 0, hy + h * 0.12);
        glowGrad.addColorStop(0, `rgba(${DUST}, 0)`);
        glowGrad.addColorStop(0.6, `rgba(${DUST}, 0.06)`);
        glowGrad.addColorStop(1, `rgba(${DUST}, 0)`);
      },

      draw(t) {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = glowGrad;
        ctx.fillRect(0, hy - h * 0.18, w, h * 0.3);

        clearBuckets(buckets);
        const half = w / 2;
        const ns = SWELLS.length;
        for (let i = 0; i < n; i++) {
          const z = mz[i];
          const X = (mu[i] * half * z) / f; // world x, camera heights
          let y = 0;
          for (let k = 0; k < ns; k++) {
            const o = k * 4;
            y +=
              SW[o] * Math.sin(SW[o + 1] * X + SW[o + 2] * z - SW[o + 3] * t);
          }
          const sy = hy + (f * (1 - y)) / z;
          if (sy > h + 3 || sy < hy - 4) continue;
          const crest = (y / AMP + 1) * 0.5; // 0 trough .. 1 crest
          const tw = 0.85 + 0.15 * Math.sin(t * 1.3 + mphase[i]);
          const a = mfade[i] * (0.12 + 1.25 * crest ** 2.5) * tw;
          if (a < 0.5 / BUCKETS) continue;
          const b = Math.min(BUCKETS - 1, (a * BUCKETS) | 0);
          buckets[b].push(half + mu[i] * half, sy, 0.5 + 1.9 / z ** 0.8);
        }
        for (let b = 0; b < BUCKETS; b++) {
          const list = buckets[b];
          if (!list.length) continue;
          ctx.fillStyle = styles[b];
          ctx.beginPath();
          for (let k = 0; k < list.length; k += 3) {
            const s = list[k + 2];
            ctx.rect(list[k] - s / 2, list[k + 1] - s / 2, s, s);
          }
          ctx.fill();
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // ASCII: a monospace grid on white (the one light scene) or, as "ascii-dark",
  // on the usual dark backdrop. Its glyphs follow
  // a slowly flowing field; the field drifts between three patterns (plasma,
  // rings, warped bands), so the art keeps reshaping itself. Each row is one
  // fillText per gray tone, so a frame is a few hundred draw calls at most.
  // ---------------------------------------------------------------------------
  function Ascii(dark = false) {
    const RAMP = " .,:;-=+*o#%@";
    const LAST = RAMP.length - 1;
    const FONT_PX = 16;
    const LINE = 19;
    // Denser glyphs stand out more: darker on white, lighter on dark.
    const TONES = dark
      ? [
          "rgba(210, 214, 226, 0.14)",
          "rgba(210, 214, 226, 0.24)",
          "rgba(210, 214, 226, 0.36)",
        ]
      : ["rgba(0, 0, 0, 0.13)", "rgba(0, 0, 0, 0.22)", "rgba(0, 0, 0, 0.32)"];
    const NT = TONES.length;
    const SPACE = 32;
    const FONT = `${FONT_PX}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;

    let w = 0,
      h = 0,
      cw = 8,
      cols = 0,
      rows = 0,
      radius, // per cell: distance from the center, in cells
      falloff, // per cell: how strongly the rings show
      twist, // per cell: angle around the center, doubled
      glyph, // per cell: ramp index for this frame
      cx1, // per column / row terms, refreshed each frame
      cx2,
      ry1,
      ry2,
      line; // char codes of one row, reused for every row and tone

    return {
      fps: 24,

      resize(W, H) {
        w = W;
        h = H;
        ctx.font = FONT;
        cw = ctx.measureText("M").width || 8;
        cols = Math.ceil(w / cw) + 1;
        rows = Math.ceil(h / LINE) + 1;
        const n = cols * rows;
        radius = new Float32Array(n);
        falloff = new Float32Array(n);
        twist = new Float32Array(n);
        glyph = new Uint8Array(n);
        const mx = cols / 2,
          my = rows / 2;
        // Cells are about twice as tall as wide: scale y so rings stay round.
        const ky = LINE / cw;
        for (let r = 0, i = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++, i++) {
            const dx = c - mx,
              dy = (r - my) * ky;
            radius[i] = Math.sqrt(dx * dx + dy * dy);
            falloff[i] = Math.exp(-radius[i] * 0.012);
            twist[i] = Math.atan2(dy, dx) * 2;
          }
        }
        cx1 = new Float32Array(cols);
        cx2 = new Float32Array(cols);
        ry1 = new Float32Array(rows);
        ry2 = new Float32Array(rows);
        line = new Uint16Array(cols);
      },

      draw(t) {
        ctx.fillStyle = dark ? theme.bg : "#ffffff";
        ctx.fillRect(0, 0, w, h);

        // Pattern weights: each fades in and out over a ~40 s cycle.
        const ph = t * 0.15;
        let wa = 0.5 + 0.5 * Math.sin(ph),
          wb = 0.5 + 0.5 * Math.sin(ph + 2.094),
          wc = 0.5 + 0.5 * Math.sin(ph + 4.189);
        wa *= wa;
        wb *= wb;
        wc *= wc;
        const wsum = wa + wb + wc;
        wa /= wsum;
        wb /= wsum;
        wc /= wsum;

        for (let c = 0; c < cols; c++) {
          cx1[c] = Math.sin(c * 0.09 + t * 0.35);
          cx2[c] = Math.sin(c * 0.045 - t * 0.22);
        }
        for (let r = 0; r < rows; r++) {
          ry1[r] = Math.sin(r * 0.17 - t * 0.28);
          ry2[r] = Math.cos(r * 0.11 + t * 0.19);
        }

        // The field, once per cell.
        const ta = t * 0.5,
          tb = t * 0.9,
          td = t * 0.3;
        for (let r = 0, i = 0; r < rows; r++) {
          const y1 = ry1[r],
            y2 = ry2[r] * 1.6 + r * 0.1 + td;
          for (let c = 0; c < cols; c++, i++) {
            const rad = radius[i];
            // plasma
            const a = (cx1[c] + y1 + Math.sin(rad * 0.12 - ta)) / 3;
            // rings, twisted a little by the angle
            const b = Math.sin(rad * 0.22 - tb + twist[i]) * falloff[i];
            // warped diagonal bands
            const d = Math.sin(c * 0.06 + cx2[c] * 2.2 + y2);
            const v = (wa * a + wb * b + wc * d) * 0.5 + 0.5; // 0..1
            glyph[i] = (v * v * (3 - 2 * v) * LAST + 0.5) | 0;
          }
        }

        // Each tone takes a third of the ramp.
        ctx.font = FONT;
        ctx.textBaseline = "top";
        for (let tone = 0; tone < NT; tone++) {
          const lo = 1 + (tone * LAST) / NT,
            hi = 1 + ((tone + 1) * LAST) / NT;
          ctx.fillStyle = TONES[tone];
          for (let r = 0, i = 0; r < rows; r++) {
            let any = false;
            for (let c = 0; c < cols; c++, i++) {
              const g = glyph[i];
              if (g >= lo && g < hi) {
                line[c] = RAMP.charCodeAt(g);
                any = true;
              } else line[c] = SPACE;
            }
            if (any)
              ctx.fillText(String.fromCharCode.apply(null, line), 0, r * LINE);
          }
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // ASCII grid shared by the scenes that keep clear of the page content
  // (Donuts, Fishes). Each frame, a scene puts characters into cells with a
  // tone; paint() then draws each row once per tone. fit() measures the box
  // around the search bar, tiles and favorites and keeps it clear, padded,
  // with a rim where art is dimmed. The rim's edges are jittered per cell (by
  // a hash, so re-fitting after a content change doesn't reshuffle them) and
  // read as dithered.
  // ---------------------------------------------------------------------------
  const hash = (i) => {
    const x = Math.sin(i * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };

  function AsciiGrid({ fontPx, line, tones, rimTones }) {
    const FONT = `${fontPx}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    const PAD = 20; // px of clear space around the content
    const RIM = 44; // px of dimmed art around the clearing
    const SPACE = 32;
    const content = document.querySelectorAll("main.stack > *");
    let w = 0,
      h = 0,
      buf; // char codes of one row, reused for every row and tone

    const g = {
      line,
      rim: rimTones, // tone to use for each tone on the clearing's rim
      cw: 9,
      cols: 0,
      rows: 0,
      code: null, // per cell: char code this frame
      tone: null, // per cell: tone index this frame, -1 when blank
      keep: null, // per cell: 0 inside the clearing, 1 on its rim, 2 outside
      // The padded content box in CSS px, rim included; null when nothing
      // is shown.
      box: null,

      fit(W, H) {
        w = W;
        h = H;
        ctx.font = FONT;
        const cw = (g.cw = ctx.measureText("M").width || 9);
        const cols = (g.cols = Math.ceil(w / cw));
        const rows = (g.rows = Math.ceil(h / line));
        const n = cols * rows;
        g.code = new Uint16Array(n);
        g.tone = new Int8Array(n);
        const keep = (g.keep = new Uint8Array(n));
        buf = new Uint16Array(cols);

        let x0 = Infinity,
          y0 = Infinity,
          x1 = -Infinity,
          y1 = -Infinity;
        for (const el of content) {
          const b = el.getBoundingClientRect();
          if (!b.width || !b.height) continue;
          x0 = Math.min(x0, b.left);
          y0 = Math.min(y0, b.top);
          x1 = Math.max(x1, b.right);
          y1 = Math.max(y1, b.bottom);
        }
        const any = x1 > x0;
        g.box = any
          ? {
              x0: x0 - PAD - RIM,
              y0: y0 - PAD - RIM,
              x1: x1 + PAD + RIM,
              y1: y1 + PAD + RIM,
            }
          : null;
        const bx = (x0 + x1) / 2,
          by = (y0 + y1) / 2,
          bw = (x1 - x0) / 2 + PAD,
          bh = (y1 - y0) / 2 + PAD;
        for (let r = 0, i = 0; r < rows; r++) {
          const dy = Math.max(0, Math.abs((r + 0.5) * line - by) - bh);
          for (let c = 0; c < cols; c++, i++) {
            const dx = Math.max(0, Math.abs((c + 0.5) * cw - bx) - bw);
            const d = any ? Math.sqrt(dx * dx + dy * dy) : Infinity;
            const jit = hash(i) * 18;
            keep[i] = d < jit ? 0 : d < RIM + jit ? 1 : 2;
          }
        }
      },

      clear() {
        g.tone.fill(-1);
      },

      // A character at a cell, unless off screen or in the clearing.
      put(c, r, ch, tn) {
        if (c < 0 || c >= g.cols || r < 0 || r >= g.rows) return;
        const k = r * g.cols + c;
        const kp = g.keep[k];
        if (!kp) return;
        g.code[k] = ch;
        g.tone[k] = kp === 1 ? rimTones[tn] : tn;
      },

      paint() {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);
        ctx.font = FONT;
        ctx.textBaseline = "top";
        const { cols, rows, code, tone } = g;
        for (let tn = 0; tn < tones.length; tn++) {
          ctx.fillStyle = tones[tn];
          for (let r = 0, i = 0; r < rows; r++) {
            let any = false;
            for (let c = 0; c < cols; c++, i++) {
              if (tone[i] === tn) {
                buf[c] = code[i];
                any = true;
              } else buf[c] = SPACE;
            }
            if (any)
              ctx.fillText(String.fromCharCode.apply(null, buf), 0, r * line);
          }
        }
      },
    };
    return g;
  }

  // ---------------------------------------------------------------------------
  // Donuts: two big shaded tori spinning in ASCII on the dark backdrop, in
  // opposite corners, over a sparse field of twinkling dots, around the
  // clearing for the page content.
  // ---------------------------------------------------------------------------
  function Donuts() {
    const RAMP = ".,-~:;=!*#$@"; // by luminance, dark to bright
    const grid = AsciiGrid({
      fontPx: 15,
      line: 17,
      tones: [
        "rgba(200, 210, 235, 0.13)",
        "rgba(200, 210, 235, 0.26)",
        "rgba(200, 210, 235, 0.42)",
        "rgba(220, 228, 250, 0.62)",
      ],
      rimTones: [0, 0, 0, 1],
    });
    // Torus: tube radius R1 around a ring of radius R2, viewed from K2 away.
    const R1 = 1,
      R2 = 2,
      K2 = 5;

    let zbuf, // per cell: 1/z of the nearest torus point this frame
      stars, // cell indices of the background dots
      starPhase,
      tori = [];

    // A torus, placed in CSS pixels, with its sin/cos tables sized so the
    // sampling leaves no holes at that size.
    function torus(x, y, rad, spinA, spinB, phase) {
      const { cw, line } = grid;
      const nP = Math.ceil(((TAU * rad) / cw) * 1.3);
      const nT = Math.ceil(((TAU * rad) / 3 / cw) * 1.6);
      const tab = (n, f) =>
        Float32Array.from({ length: n }, (_, i) => f((i / n) * TAU));
      return {
        col: x / cw,
        row: y / line,
        // Projection scale so the outer edge lands about `rad` px out.
        kx: (rad * K2) / (R1 + R2) / cw,
        ky: (rad * K2) / (R1 + R2) / line,
        spinA,
        spinB,
        phase,
        cosP: tab(nP, Math.cos),
        sinP: tab(nP, Math.sin),
        cosT: tab(nT, Math.cos),
        sinT: tab(nT, Math.sin),
      };
    }

    function drawTorus(d, t) {
      const A = d.phase + t * d.spinA,
        B = d.phase * 0.7 + t * d.spinB;
      const cA = Math.cos(A),
        sA = Math.sin(A),
        cB = Math.cos(B),
        sB = Math.sin(B);
      const { cosP, sinP, cosT, sinT, col, row, kx, ky } = d;
      const { cols, rows, keep, code, tone } = grid;
      for (let j = 0; j < cosT.length; j++) {
        const ct = cosT[j],
          st = sinT[j];
        const cx = R2 + R1 * ct,
          cy = R1 * st;
        for (let i = 0; i < cosP.length; i++) {
          const cp = cosP[i],
            sp = sinP[i];
          const ooz = 1 / (K2 + cA * cx * sp + cy * sA);
          const xp =
            (col + kx * ooz * (cx * (cB * cp + sA * sB * sp) - cy * cA * sB)) |
            0;
          if (xp < 0 || xp >= cols) continue;
          const yp =
            (row - ky * ooz * (cx * (sB * cp - sA * cB * sp) + cy * cA * cB)) |
            0;
          if (yp < 0 || yp >= rows) continue;
          const k = yp * cols + xp;
          if (ooz <= zbuf[k] || !keep[k]) continue;
          zbuf[k] = ooz;
          const L =
            cp * ct * sB -
            cA * ct * sp -
            sA * st +
            cB * (cA * st - ct * sA * sp);
          // L is in -√2..√2; the unlit side still shows as dots.
          const g = L > 0 ? Math.min((L * 8) | 0, RAMP.length - 1) : 0;
          code[k] = RAMP.charCodeAt(g);
          const tn = g < 3 ? 0 : g < 6 ? 1 : g < 9 ? 2 : 3;
          tone[k] = keep[k] === 1 ? Math.max(0, tn - 2) : tn;
        }
      }
    }

    return {
      fps: 24,
      fitsContent: true,

      resize(w, h) {
        grid.fit(w, h);
        const { cols, rows, keep } = grid;
        zbuf = new Float32Array(cols * rows);
        const list = [];
        for (let i = 0; i < keep.length; i++)
          if (keep[i] && hash(i + 7919) < 0.02) list.push(i);
        stars = Uint32Array.from(list);
        starPhase = Float32Array.from(list, (i) => hash(i + 104729) * TAU);

        // Two tori in opposite corners, partly off screen, where the space
        // around the content is. The clearing cuts off any part that would
        // reach under it.
        const rad = Math.min(h * 0.32, w * 0.24);
        tori = [
          torus(w * 0.09, h * 0.12, rad, 0.31, 0.17, 0),
          torus(w * 0.91, h * 0.88, rad * 0.85, -0.23, 0.29, 2.1),
        ];
      },

      draw(t) {
        grid.clear();
        zbuf.fill(0);
        const { code, tone } = grid;
        for (let s = 0; s < stars.length; s++) {
          const v = Math.sin(t * 0.8 + starPhase[s]);
          if (v < -0.2) continue;
          const k = stars[s];
          code[k] = v > 0.85 ? 43 : v > 0.4 ? 46 : 96; // + . `
          tone[k] = 0;
        }
        for (let i = 0; i < tori.length; i++) drawTorus(tori[i], t);
        grid.paint();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Fishes: an ASCII aquarium around the clearing for the page content.
  // Fish swim across in lanes above and below the content (anywhere, behind
  // the clearing, when it leaves no room), bubbles rise, and seaweed sways
  // along the bottom.
  // ---------------------------------------------------------------------------
  function Fishes() {
    const grid = AsciiGrid({
      fontPx: 15,
      line: 17,
      tones: [
        "rgba(170, 215, 235, 0.28)", // bubbles
        "rgba(120, 200, 150, 0.36)", // seaweed
        "rgba(170, 215, 235, 0.68)", // fish
        "rgba(225, 240, 250, 0.78)", // pale fish
        "rgba(255, 170, 110, 0.78)", // orange fish
      ],
      rimTones: [0, 0, 0, 0, 0],
    });
    // Facing right; the left-facing copies are mirrored.
    const SPRITES = [
      ["><>"],
      ["><('>"],
      ["><(('>"],
      ["><((('>"],
      ["  __", "><_'>"],
      ["  .--.", "><  o )", "  `--'"],
    ];
    const FLIP = {
      "<": ">",
      ">": "<",
      "(": ")",
      ")": "(",
      "/": "\\",
      "\\": "/",
    };
    const codes = (s) => Uint16Array.from(s, (ch) => ch.charCodeAt(0));
    // [sprite][0 = right, 1 = left] → array of rows of char codes.
    const ART = SPRITES.map((rowsOf) => {
      const width = Math.max(...rowsOf.map((l) => l.length));
      const left = rowsOf.map((l) =>
        [...l.padEnd(width)]
          .toReversed()
          .map((ch) => FLIP[ch] || ch)
          .join(""),
      );
      return [rowsOf.map(codes), left.map(codes)];
    });
    const WIDTH = SPRITES.map((r) => Math.max(...r.map((l) => l.length)));
    const BUBBLES = 36;
    const DOT = 46,
      SMALL = 111,
      BIG = 79; // . o O

    let free, // per row: 1 when a fish lane may use it
      lanes = [], // rows usable as the top of a one-row fish
      fish = [],
      bubbles = null, // x, y (cells), speed (rows/s), phase: 4 per bubble
      weed = []; // [column, height, phase]

    const rand = (a, b) => a + Math.random() * (b - a);

    // A lane where all of the sprite's rows are free, or any row if none is.
    function laneFor(s) {
      const tall = ART[s][0].length;
      for (let tries = 0; tries < 12 && lanes.length; tries++) {
        const r = lanes[(Math.random() * lanes.length) | 0];
        let ok = r + tall <= grid.rows;
        for (let k = 1; ok && k < tall; k++) ok = free[r + k] === 1;
        if (ok) return r;
      }
      return (Math.random() * Math.max(1, grid.rows - tall)) | 0;
    }

    function spawn(f, anywhere) {
      f.s = (Math.random() * SPRITES.length) | 0;
      f.dir = Math.random() < 0.5 ? 1 : -1;
      // Bigger fish swim slower.
      f.speed = rand(7, 12) / Math.sqrt(WIDTH[f.s]) + rand(0, 1.5);
      f.tn = 2 + ((Math.random() * 3) | 0);
      f.row = laneFor(f.s);
      f.x = anywhere
        ? rand(-WIDTH[f.s], grid.cols)
        : f.dir > 0
          ? -WIDTH[f.s] - rand(0, 20)
          : grid.cols + rand(0, 20);
    }

    function laneOk(f) {
      const tall = ART[f.s][0].length;
      if (f.row + tall > grid.rows) return false;
      if (!lanes.length) return true;
      for (let k = 0; k < tall; k++) if (!free[f.row + k]) return false;
      return true;
    }

    return {
      fps: 20,
      fitsContent: true,

      resize(w, h) {
        grid.fit(w, h);
        const { cols, rows, line, box } = grid;

        // Rows clear of the content box, rim included, across the whole
        // width.
        free = new Uint8Array(rows);
        lanes = [];
        for (let r = 0; r < rows; r++) {
          const top = r * line;
          if (!box || top + line <= box.y0 || top >= box.y1) {
            free[r] = 1;
            lanes.push(r);
          }
        }
        // Too few free rows to swim in: fish pass behind the clearing.
        if (lanes.length < 3) {
          free.fill(1);
          lanes = [];
        }

        // Keep the fish already swimming (a re-fit shouldn't make them
        // jump), moving only those whose lane is gone.
        const want = Math.round(
          Math.min(22, Math.max(5, ((lanes.length || rows) * cols) / 400)),
        );
        const first = !fish.length;
        while (fish.length < want) {
          const f = {};
          spawn(f, true);
          fish.push(f);
        }
        fish.length = want;
        if (!first) for (const f of fish) if (!laneOk(f)) f.row = laneFor(f.s);

        if (!bubbles) {
          bubbles = new Float32Array(BUBBLES * 4);
          for (let i = 0; i < BUBBLES; i++) {
            bubbles[i * 4] = rand(0, cols);
            bubbles[i * 4 + 1] = rand(0, rows);
            bubbles[i * 4 + 2] = rand(1.5, 4);
            bubbles[i * 4 + 3] = rand(0, TAU);
          }
        }

        // Seaweed every 6–16 columns, taller with more room below the box.
        const room = box ? Math.max(0, rows - Math.ceil(box.y1 / line)) : rows;
        const maxH = Math.max(3, Math.min(10, room - 1));
        weed = [];
        for (let c = 2, k = 0; c < cols - 1; k++) {
          weed.push([
            c,
            2 + Math.round(hash(k + 31) * (maxH - 2)),
            hash(k) * TAU,
          ]);
          c += 6 + Math.round(hash(k + 77) * 10);
        }
      },

      draw(t, dt) {
        grid.clear();
        const { cols, rows } = grid;

        for (let i = 0; i < BUBBLES; i++) {
          const o = i * 4;
          let y = (bubbles[o + 1] -= bubbles[o + 2] * dt);
          if (y < -1) {
            y = bubbles[o + 1] = rows + rand(0, 6);
            bubbles[o] = rand(0, cols);
          }
          const x = Math.round(bubbles[o] + Math.sin(t * 2 + bubbles[o + 3]));
          // Bubbles grow as they rise.
          const ch = y < rows * 0.35 ? BIG : y < rows * 0.7 ? SMALL : DOT;
          grid.put(x, y | 0, ch, 0);
        }

        for (let i = 0; i < weed.length; i++) {
          const [c, tall, ph] = weed[i];
          for (let k = 0; k < tall; k++) {
            const s = Math.sin(t * 1.1 + ph - k * 0.55);
            // The tip sways further than the root.
            const dx = Math.round(s * Math.min(1, k * 0.25));
            grid.put(c + dx, rows - 1 - k, s > 0 ? 41 : 40, 1); // ) (
          }
        }

        for (let i = 0; i < fish.length; i++) {
          const f = fish[i];
          f.x += f.dir * f.speed * dt;
          if (f.x > cols + 2 || f.x < -WIDTH[f.s] - 2) spawn(f, false);
          const art = ART[f.s][f.dir > 0 ? 0 : 1];
          const x = Math.round(f.x);
          for (let r = 0; r < art.length; r++) {
            const lineCodes = art[r];
            for (let c = 0; c < lineCodes.length; c++)
              if (lineCodes[c] !== 32)
                grid.put(x + c, f.row + r, lineCodes[c], f.tn);
          }
        }

        grid.paint();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Fish model shared by Big fish and Sea life.
  // ---------------------------------------------------------------------------
  const FISH_WIDE = 0.5; // body width over height: fish are flat

  // Body radius along the fish, u = 0 at the nose to 1 at the tail.
  const fishRadius = (u) =>
    0.48 * Math.pow(Math.sin(Math.PI * Math.pow(Math.min(u, 1), 0.65)), 0.85);

  // Sample points in fish space (x from +1 at the nose to -1 at the tail,
  // y up, z away from the viewer), with normals, and u for the swimming wave.
  // `step` is the spacing in fish units that leaves no holes on screen.
  // The last value is 0 on the body, or the shading factor of a fin. Each
  // point goes to add(x, y, z, nx, ny, nz, u, fin); normals are not unit length.
  function fishModel(step, add) {
    const nU = Math.ceil(2 / step);
    for (let i = 0; i <= nU; i++) {
      const u = i / nU,
        r = fishRadius(u);
      const dr =
        (fishRadius(u + 0.01) - fishRadius(Math.max(0, u - 0.01))) / 0.02;
      const nV = Math.max(6, Math.ceil((TAU * r) / step));
      for (let j = 0; j < nV; j++) {
        const v = (j / nV) * TAU,
          c = Math.cos(v),
          s = Math.sin(v);
        add(
          1 - 2 * u,
          r * c,
          r * FISH_WIDE * s,
          dr / 2,
          c,
          s / FISH_WIDE,
          u,
          0,
        );
      }
    }
    // Forked tail fin, fanning out behind the tail.
    const nS = Math.ceil(0.45 / step),
      nT = Math.ceil(1 / step);
    for (let i = 0; i <= nS; i++) {
      const s = i / nS;
      for (let j = -nT; j <= nT; j++) {
        const t = j / nT;
        // Ribs fanning out from the base shade the fin in stripes.
        add(
          -0.96 - s * 0.45 * (0.35 + 0.65 * Math.abs(t)),
          t * (0.05 + s * 0.45),
          0,
          0,
          0,
          1,
          1 + s * 0.3,
          0.55 + 0.4 * (0.5 + 0.5 * Math.cos(t * Math.PI * 5)),
        );
      }
    }
    // Dorsal fin on top, swept back, and a small one underneath.
    const fin = (u0, u1, height, sign) => {
      const nA = Math.ceil((2 * (u1 - u0)) / step),
        nB = Math.ceil(height / step);
      for (let i = 0; i <= nA; i++) {
        const a = i / nA,
          u = u0 + a * (u1 - u0);
        const f = height * Math.pow(Math.sin(Math.PI * a), 0.8) * (1 - 0.4 * a);
        for (let j = 1; j <= nB; j++) {
          const y = fishRadius(u) * 0.95 + (j / nB) * f;
          const rib = 0.55 + 0.4 * (0.5 + 0.5 * Math.cos(a * Math.PI * 7));
          add(1 - 2 * u - (j / nB) * f * 0.6, sign * y, 0, 0, 0, 1, u, rib);
        }
      }
    };
    fin(0.3, 0.62, 0.24, 1);
    fin(0.6, 0.78, 0.1, -1);
  }

  // ---------------------------------------------------------------------------
  // Big fish: large fish modeled in 3D and shaded in ASCII like the Donuts,
  // swimming through the space above and below the page content. Each is a
  // flattened body of revolution with a forked tail and two fins, sampled as
  // points; it undulates as it swims and turns toward and away from the
  // viewer, so its shading shifts. A few bubbles rise around them.
  // ---------------------------------------------------------------------------
  function BigFish() {
    const RAMP = ".,-~:;=!*#$@"; // by luminance, dark to bright
    const LAST = RAMP.length - 1;
    const RAMPC = Uint16Array.from(RAMP, (ch) => ch.charCodeAt(0));
    const grid = AsciiGrid({
      fontPx: 15,
      line: 17,
      tones: [
        // cool fish, dark to bright
        "rgba(185, 215, 240, 0.14)",
        "rgba(185, 215, 240, 0.28)",
        "rgba(185, 215, 240, 0.45)",
        "rgba(215, 235, 250, 0.66)",
        // warm fish
        "rgba(255, 170, 110, 0.16)",
        "rgba(255, 170, 110, 0.32)",
        "rgba(255, 175, 115, 0.5)",
        "rgba(255, 205, 160, 0.72)",
      ],
      rimTones: [0, 0, 0, 1, 4, 4, 4, 5],
    });
    const D = 4; // camera distance, in fish half-lengths
    const BUBBLES = 28;
    const EYE = 79; // O

    // Points of one fish, with normals normalized, 8 values each.
    function model(step) {
      const P = [];
      fishModel(step, (x, y, z, nx, ny, nz, u, fin) => {
        const l = Math.hypot(nx, ny, nz) || 1;
        P.push(x, y, z, nx / l, ny / l, nz / l, u, fin);
      });
      return Float32Array.from(P);
    }

    let fish = [],
      bands = [], // [top, bottom] in px of the open space to swim in
      zbuf,
      bubbles = null; // x, y (cells), speed (rows/s), phase: 4 per bubble

    const rand = (a, b) => a + Math.random() * (b - a);

    // Size and lane for a fish from its band; rebuilds its points if its
    // size changed.
    function place(f) {
      const [top, bottom] = bands[f.band % bands.length];
      const room = bottom - top;
      const len =
        Math.max(200, Math.min(520, grid.cols * grid.cw * 0.42, room * 1.5)) *
        f.scale;
      f.y = (top + bottom) / 2;
      if (f.len !== len) {
        f.len = len;
        f.pts = model(((grid.cw * 2) / len) * 0.6);
      }
    }

    function enter(f, anywhere) {
      const w = grid.cols * grid.cw;
      f.dir = Math.random() < 0.5 ? 1 : -1;
      f.speed = rand(0.08, 0.14); // body lengths per second
      f.phase = rand(0, TAU);
      f.x = anywhere
        ? rand(0.1, 0.9) * w
        : f.dir > 0
          ? -f.len * 0.7
          : w + f.len * 0.7;
    }

    function drawFish(f, t) {
      const { cols, rows, cw, line, keep, code, tone } = grid;
      const base = f.warm ? 4 : 0;
      // Heading, with a slow turn toward and away from the viewer, and a
      // little pitch.
      const yaw =
        (f.dir > 0 ? 0 : Math.PI) + Math.sin(t * 0.35 + f.phase) * 0.55;
      const pitch = Math.sin(t * 0.27 + f.phase * 1.3) * 0.12;
      const cy = Math.cos(yaw),
        sy = Math.sin(yaw),
        cp = Math.cos(pitch),
        sp = Math.sin(pitch);
      const k = (f.len * D) / 2;
      const kx = k / cw,
        ky = k / line,
        col = f.x / cw,
        row = f.y / line;
      const beat = t * 3.2 + f.phase;
      const pts = f.pts;
      for (let i = 0; i < pts.length; i += 8) {
        const u = pts[i + 6];
        // Swimming wave: grows toward the tail.
        const sway = Math.sin(beat - u * 3) * 0.16 * u * u;
        let x = pts[i],
          y = pts[i + 1],
          z = pts[i + 2] + sway;
        let nx = pts[i + 3],
          ny = pts[i + 4],
          nz = pts[i + 5];
        // Pitch (around z), then yaw (around y).
        let x1 = x * cp - y * sp;
        y = x * sp + y * cp;
        x = x1 * cy + z * sy;
        z = -x1 * sy + z * cy;
        x1 = nx * cp - ny * sp;
        ny = nx * sp + ny * cp;
        nx = x1 * cy + nz * sy;
        nz = -x1 * sy + nz * cy;
        const ooz = 1 / (D + z);
        const xp = (col + kx * ooz * x) | 0;
        if (xp < 0 || xp >= cols) continue;
        const yp = (row - ky * ooz * y) | 0;
        if (yp < 0 || yp >= rows) continue;
        const c = yp * cols + xp;
        if (ooz <= zbuf[c] || !keep[c]) continue;
        zbuf[c] = ooz;
        // Light from above and in front, as on the Donuts; fins are thin,
        // so they catch it on either side.
        let L = (ny - nz) * Math.SQRT1_2;
        const rib = pts[i + 7];
        if (rib) L = Math.abs(L) * rib;
        const g = L > 0 ? Math.min((L * (LAST + 1)) | 0, LAST) : 0;
        code[c] = RAMPC[g];
        const tn = g < 3 ? 0 : g < 6 ? 1 : g < 9 ? 2 : 3;
        tone[c] = keep[c] === 1 ? grid.rim[base + tn] : base + tn;
      }
      // The eye on the side facing the viewer, where the body is in front.
      const ex = 0.72,
        ey = 0.07,
        ez = fishRadius(0.14) * FISH_WIDE;
      for (const side of [1, -1]) {
        let x = ex * cp - ey * sp;
        const y = ex * sp + ey * cp;
        const z0 = ez * side;
        const z = -x * sy + z0 * cy;
        x = x * cy + z0 * sy;
        const ooz = 1 / (D + z);
        const xp = (col + kx * ooz * x) | 0,
          yp = (row - ky * ooz * y) | 0;
        if (xp < 0 || xp >= cols || yp < 0 || yp >= rows) continue;
        const c = yp * cols + xp;
        if (keep[c] === 2 && ooz >= zbuf[c] * 0.995) {
          code[c] = EYE;
          tone[c] = base + 3;
        }
      }
    }

    return {
      fps: 24,
      fitsContent: true,

      resize(w, h) {
        grid.fit(w, h);
        const { cols, rows, box } = grid;
        zbuf = new Float32Array(cols * rows);

        // The open space above and below the content, larger one first;
        // with nothing shown, the top and bottom halves.
        bands = box
          ? [
              [0, Math.max(0, box.y0)],
              [Math.min(h, box.y1), h],
            ]
          : [
              [0, h / 2],
              [h / 2, h],
            ];
        bands.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));

        // One fish per band and a smaller one sharing the larger band. A
        // re-fit keeps them swimming where they are.
        if (!fish.length) {
          fish = [
            { band: 0, scale: 1, warm: false },
            { band: 1, scale: 0.9, warm: true },
            { band: 0, scale: 0.6, warm: false },
          ];
          for (const f of fish) {
            place(f);
            enter(f, true);
          }
        } else for (const f of fish) place(f);

        if (!bubbles) {
          bubbles = new Float32Array(BUBBLES * 4);
          for (let i = 0; i < BUBBLES; i++) {
            bubbles[i * 4] = rand(0, cols);
            bubbles[i * 4 + 1] = rand(0, rows);
            bubbles[i * 4 + 2] = rand(1, 3);
            bubbles[i * 4 + 3] = rand(0, TAU);
          }
        }
      },

      draw(t, dt) {
        grid.clear();
        zbuf.fill(0);
        const { cols, rows, cw } = grid;
        const w = cols * cw;

        for (let i = 0; i < BUBBLES; i++) {
          const o = i * 4;
          let y = (bubbles[o + 1] -= bubbles[o + 2] * dt);
          if (y < -1) {
            y = bubbles[o + 1] = rows + rand(0, 6);
            bubbles[o] = rand(0, cols);
          }
          const x = Math.round(bubbles[o] + Math.sin(t * 1.6 + bubbles[o + 3]));
          grid.put(x, y | 0, y < rows * 0.4 ? 111 : 46, 0); // o .
        }

        for (const f of fish) {
          f.x += f.dir * f.speed * f.len * dt;
          if (f.dir > 0 ? f.x > w + f.len * 0.8 : f.x < -f.len * 0.8)
            enter(f, false);
          drawFish(f, t);
        }

        grid.paint();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Sea life: Big fish joined by manta rays, sea turtles and jellyfish, all
  // modeled in 3D and shaded in ASCII the same way, over rising bubbles and
  // a fringe of seaweed. Rays and turtles swim flat and are seen a little
  // from above; jellies pulse along, trailing their tentacles. When one
  // creature leaves, the kind least on screen enters, so the cast changes.
  // ---------------------------------------------------------------------------
  function SeaLife() {
    const RAMP = ".,-~:;=!*#$@"; // by luminance, dark to bright
    const LAST = RAMP.length - 1;
    const RAMPC = Uint16Array.from(RAMP, (ch) => ch.charCodeAt(0));
    // Four tones per palette, dark to bright.
    const COOL = 0,
      WARM = 4,
      VIOLET = 8,
      GREEN = 12;
    const grid = AsciiGrid({
      // Small characters, so the creatures are drawn in fine detail.
      fontPx: 10,
      line: 11,
      tones: [
        "rgba(185, 215, 240, 0.14)",
        "rgba(185, 215, 240, 0.28)",
        "rgba(185, 215, 240, 0.45)",
        "rgba(215, 235, 250, 0.66)",
        "rgba(255, 170, 110, 0.16)",
        "rgba(255, 170, 110, 0.32)",
        "rgba(255, 175, 115, 0.5)",
        "rgba(255, 205, 160, 0.72)",
        // jellies are see-through: a little fainter
        "rgba(215, 165, 255, 0.13)",
        "rgba(215, 165, 255, 0.26)",
        "rgba(225, 180, 255, 0.42)",
        "rgba(240, 215, 255, 0.62)",
        "rgba(140, 210, 150, 0.15)",
        "rgba(140, 210, 150, 0.3)",
        "rgba(150, 220, 160, 0.47)",
        "rgba(200, 240, 190, 0.68)",
      ],
      rimTones: [0, 0, 0, 1, 4, 4, 4, 5, 8, 8, 8, 9, 12, 12, 12, 13],
    });
    const D = 5; // camera distance, in model half-lengths
    const STRIDE = 9; // x, y, z, nx, ny, nz, u, shading, part
    const BUBBLES = 44;
    const EYE = 79; // O
    const FISH = 0,
      RAY = 1,
      TURTLE = 2,
      JELLY = 3;
    // Which part of a creature a point is on, for how it moves.
    const BODY = 0,
      FRONT = 1, // turtle flippers
      REAR = 2,
      STRAND = 3, // jelly tentacles and arms
      TAIL = 4; // ray tail
    // Length relative to a fish's, so each kind fills a band about as much.
    const SIZE = [1, 0.5, 0.7, 0.72];
    // How far each kind reaches above and below its center, in half-lengths.
    const REACH = [0.75, 0.75, 1, 1, 0.8, 0.8, 1, 1.4];
    // Speed range in body lengths per second.
    const SPEED = [0.08, 0.14, 0.06, 0.1, 0.05, 0.08, 0.04, 0.06];
    // An eye on each side, in model space, z for the near one (mirrored).
    const EYES = [
      [0.72, 0.07, fishRadius(0.14) * FISH_WIDE],
      null,
      [0.8, 0.04, 0.1],
      null,
    ];

    // Sample points of a creature, STRIDE values each. In the shading slot,
    // 0 shades by the light, a negative value scales that (patterns), and a
    // positive one marks a thin surface lit from either side, scaled by it.
    // x runs from the tail to the head (+), y is up, z away from the viewer.
    function model(kind, step) {
      const P = [];
      let part = BODY;
      const add = (x, y, z, nx, ny, nz, u, m) => {
        const l = Math.hypot(nx, ny, nz) || 1;
        P.push(x, y, z, nx / l, ny / l, nz / l, u, m, part);
      };

      if (kind === FISH) fishModel(step, add);
      else if (kind === RAY) {
        // Wings: half-span along the body, widest ahead of the middle, over a
        // thin body that tapers to the wing tips. u is the signed span.
        const span = (a) =>
          0.22 + 1.28 * Math.pow(Math.sin(Math.PI * Math.pow(a, 0.7)), 1.3);
        const nX = Math.ceil(1.4 / step);
        for (let i = 0; i <= nX; i++) {
          const a = i / nX,
            x = 0.7 - 1.4 * a,
            s = span(a),
            nZ = Math.ceil((2 * s) / step);
          for (let j = 0; j <= nZ; j++) {
            const z = -s + (2 * s * j) / nZ,
              q = Math.min(1, (z / s) ** 2);
            const T = 0.16 * Math.pow(1 - q, 1.5);
            const dT = (-0.48 * Math.sqrt(1 - q) * z) / (s * s);
            // Brighter along the back, darker toward the tips.
            const m = 0.4 + 0.45 * (1 - q);
            add(x, T, z, 0, 1, -dT, z / 1.5, -m);
            add(x, -0.6 * T, z, 0, -1, -0.6 * dT, z / 1.5, -0.8 * m);
          }
        }
        // Two horn-like flaps in front of the head.
        const nH = Math.ceil(0.2 / step),
          nW = Math.ceil(0.08 / step);
        for (const side of [1, -1])
          for (let i = 0; i <= nH; i++)
            for (let j = 0; j <= nW; j++) {
              const a = i / nH;
              const z = side * (0.12 + (0.08 * j) / nW);
              add(0.7 + 0.18 * a, -0.03 - 0.06 * a, z, 0, 1, 0, z / 1.5, 0.7);
            }
        part = TAIL;
        const nT = Math.ceil(0.9 / step);
        for (let i = 0; i <= nT; i++)
          add(-0.62 - (0.9 * i) / nT, 0, 0, 0, 1, 0, i / nT, 0.55);
      } else if (kind === TURTLE) {
        // Shell: the top half of an ellipsoid, grooved between its plates,
        // over a flat underside.
        const A = 0.6,
          B = 0.28,
          C = 0.5,
          cx = -0.05;
        const nP = Math.ceil((Math.PI / 2) * (A / step));
        for (let i = 0; i <= nP; i++) {
          const ph = (i / nP) * (Math.PI / 2),
            sp = Math.sin(ph),
            cp = Math.cos(ph),
            nT = Math.max(1, Math.ceil((TAU * sp * A) / step));
          for (let j = 0; j < nT; j++) {
            const th = (j / nT) * TAU,
              ct = Math.cos(th),
              st = Math.sin(th),
              x = cx + A * sp * ct,
              z = C * sp * st;
            const q = Math.min(
              Math.abs(Math.sin(x * 8)),
              Math.abs(Math.sin(z * 8 + x * 4)),
            );
            // Darker at the rim of plates around the edge.
            const m = (0.4 + 0.42 * Math.min(1, q * 3)) * (sp > 0.93 ? 0.7 : 1);
            add(x, B * cp, z, (sp * ct) / A, cp / B, (sp * st) / C, 0, -m);
          }
        }
        const nX = Math.ceil((2 * A) / step);
        for (let i = 0; i <= nX; i++) {
          const x = -A + (2 * A * i) / nX,
            s = C * Math.sqrt(Math.max(0, 1 - (x / A) ** 2)),
            nZ = Math.ceil((2 * s) / step);
          for (let j = 0; j <= nZ; j++)
            add(cx + x, 0, -s + (2 * s * j) / nZ, 0, -1, 0, 0, -0.6);
        }
        // Head: a small ellipsoid poking out in front.
        const hx = 0.7,
          hy = 0.03,
          rx = 0.19,
          rr = 0.12;
        const nH = Math.ceil((Math.PI * rx) / step);
        for (let i = 0; i <= nH; i++) {
          const ph = (i / nH) * Math.PI,
            sp = Math.sin(ph),
            cp = Math.cos(ph),
            nT = Math.max(1, Math.ceil((TAU * sp * rx) / step));
          for (let j = 0; j < nT; j++) {
            const th = (j / nT) * TAU,
              ct = Math.cos(th),
              st = Math.sin(th);
            add(
              hx + rx * sp * ct,
              hy + rr * cp,
              rr * sp * st,
              (sp * ct) / rx,
              cp / rr,
              (sp * st) / rr,
              0,
              -0.75,
            );
          }
        }
        // Flat flippers, from the shoulder out to a pointed tip: long ones in
        // front, short ones behind.
        const flipper = (p, sx, sz, tx, tz, wide) => {
          part = p;
          const dx = tx - sx,
            dz = tz - sz,
            l = Math.hypot(dx, dz),
            px = dz / l,
            pz = -dx / l,
            nS = Math.ceil(l / step),
            nW = Math.ceil((2 * wide) / step);
          for (let i = 0; i <= nS; i++) {
            const a = i / nS,
              w = wide * Math.pow(Math.sin(Math.PI * (0.15 + 0.85 * a)), 0.7);
            for (let j = 0; j <= nW; j++) {
              const t = ((2 * j) / nW - 1) * w;
              add(
                sx + dx * a + px * t,
                0,
                sz + dz * a + pz * t,
                0,
                1,
                0,
                0,
                0.68 - 0.2 * a,
              );
            }
          }
        };
        for (const side of [1, -1]) {
          flipper(FRONT, 0.3, 0.4 * side, -0.2, 1.05 * side, 0.16);
          flipper(REAR, -0.5, 0.3 * side, -0.85, 0.62 * side, 0.1);
        }
      } else {
        // Bell: a dome curling in a little past its widest, ribbed.
        const R = 0.55,
          H = 0.75,
          cy = 0.45,
          nP = Math.ceil((1.8 * R) / step);
        for (let i = 0; i <= nP; i++) {
          const ph = (i / nP) * 1.8,
            sp = Math.sin(ph),
            cp = Math.cos(ph),
            nT = Math.max(1, Math.ceil((TAU * sp * R) / step));
          for (let j = 0; j < nT; j++) {
            const th = (j / nT) * TAU,
              ct = Math.cos(th),
              st = Math.sin(th);
            add(
              R * sp * ct,
              cy + H * R * cp,
              R * sp * st,
              (sp * ct) / R,
              cp / (H * R),
              (sp * st) / R,
              0,
              -(0.75 + 0.25 * Math.cos(th * 8)),
            );
          }
        }
        // Tentacles hanging from the rim, u down along them, and frilly arms
        // from the middle; thin, so lit from either side and fading out.
        part = STRAND;
        const rimY = cy + H * R * Math.cos(1.8),
          rimR = R * Math.sin(1.8) * 0.95,
          ds = step * 0.8;
        for (let k = 0; k < 12; k++) {
          const th = ((k + 0.3 * hash(k + 5)) / 12) * TAU,
            len = 1.1 + 0.6 * hash(k + 17),
            n = Math.ceil(len / ds);
          for (let i = 0; i <= n; i++) {
            const u = (len * i) / n;
            add(
              rimR * Math.cos(th),
              rimY - u,
              rimR * Math.sin(th),
              0,
              0,
              -1,
              u,
              1.1 - (0.5 * u) / len,
            );
          }
        }
        for (let k = 0; k < 4; k++) {
          const th = (k / 4) * TAU + 0.4,
            n = Math.ceil(0.9 / ds);
          for (let i = 0; i <= n; i++) {
            const u = (0.9 * i) / n,
              frill = 0.05 * (1 + 0.6 * Math.sin(u * 14));
            for (const o of [-1, 0, 1]) {
              const r = 0.1 + o * frill * 0.3;
              add(
                r * Math.cos(th) - o * frill * Math.sin(th),
                rimY + 0.05 - u,
                r * Math.sin(th) + o * frill * Math.cos(th),
                0,
                0,
                -1,
                u,
                0.85 - 0.3 * u,
              );
            }
          }
        }
      }
      return Float32Array.from(P);
    }

    let cast = [],
      bands = [], // [top, bottom] in px of the open space to swim in
      zbuf, // per cell: nearest depth drawn this frame, scaled by creature size
      bubbles = null, // x, y (cells), speed (rows/s), phase: 4 per bubble
      weed = []; // [column, height, phase]

    const rand = (a, b) => a + Math.random() * (b - a);

    // The kind least on screen besides this creature, preferring a change.
    function pickKind(f) {
      const n = [0, 0, 0, 0];
      for (const o of cast) if (o !== f && o.kind >= 0) n[o.kind]++;
      if (f.kind >= 0) n[f.kind] += 0.5;
      let best = Infinity,
        pick = 0,
        ties = 0;
      for (let k = 0; k < 4; k++) {
        if (n[k] < best) {
          best = n[k];
          pick = k;
          ties = 1;
        } else if (n[k] === best && Math.random() < 1 / ++ties) pick = k;
      }
      return pick;
    }

    // Size and lane from the creature's band; rebuilds its points if its
    // size or kind changed.
    function place(f) {
      const [top, bottom] = bands[f.band % bands.length];
      f.room = bottom - top;
      f.mid = (top + bottom) / 2;
      // Never taller than the band (above a minimum size).
      const fit = (1.9 * f.room) / (REACH[f.kind * 2] + REACH[f.kind * 2 + 1]);
      const len = Math.max(
        90,
        Math.min(
          fit * f.scale,
          Math.max(
            200,
            Math.min(520, grid.cols * grid.cw * 0.42, f.room * 1.5),
          ) *
            f.scale *
            SIZE[f.kind],
        ),
      );
      if (f.len !== len || f.built !== f.kind) {
        f.len = len;
        f.built = f.kind;
        f.pts = model(f.kind, ((grid.cw * 2) / len) * 0.6);
      }
    }

    function enter(f, anywhere) {
      f.kind = pickKind(f);
      place(f);
      const w = grid.cols * grid.cw;
      f.pal =
        f.kind === TURTLE
          ? GREEN
          : f.kind === JELLY
            ? Math.random() < 0.7
              ? VIOLET
              : WARM
            : f.kind === RAY || Math.random() < 0.5
              ? COOL
              : WARM;
      f.dir = Math.random() < 0.5 ? 1 : -1;
      f.speed = rand(SPEED[f.kind * 2], SPEED[f.kind * 2 + 1]);
      f.phase = rand(0, TAU);
      f.off = rand(-1, 1); // where in its band, vertically
      f.x = anywhere ? rand(0.1, 0.9) * w : f.dir > 0 ? -f.len : w + f.len;
    }

    // Orientation as a matrix: spin (around y), bank (x), pitch (z), heading
    // (y), then a tilt (x) of the whole that shows the creature from above.
    const M = new Float64Array(9);
    function turnX(a) {
      const c = Math.cos(a),
        s = Math.sin(a);
      for (let j = 0; j < 3; j++) {
        const y = M[3 + j],
          z = M[6 + j];
        M[3 + j] = c * y - s * z;
        M[6 + j] = s * y + c * z;
      }
    }
    function turnY(a) {
      const c = Math.cos(a),
        s = Math.sin(a);
      for (let j = 0; j < 3; j++) {
        const x = M[j],
          z = M[6 + j];
        M[j] = c * x + s * z;
        M[6 + j] = -s * x + c * z;
      }
    }
    function turnZ(a) {
      const c = Math.cos(a),
        s = Math.sin(a);
      for (let j = 0; j < 3; j++) {
        const x = M[j],
          y = M[3 + j];
        M[j] = c * x - s * y;
        M[3 + j] = s * x + c * y;
      }
    }
    function orient(spin, bank, pitch, heading, tilt) {
      M.fill(0);
      M[0] = M[4] = M[8] = 1;
      if (spin) turnY(spin);
      if (bank) turnX(bank);
      if (pitch) turnZ(pitch);
      if (heading) turnY(heading);
      if (tilt) turnX(tilt);
    }

    function drawCreature(f, t) {
      const { cols, rows, cw, line, keep, code, tone, rim } = grid;
      const kind = f.kind,
        base = f.pal,
        ph = f.phase,
        len = f.len;
      const heading = f.dir > 0 ? 0 : Math.PI;
      let beat = 0,
        fs = 0, // front flippers: sine and cosine of their stroke
        fc = 1,
        rs = 0, // rear flippers
        rc = 1,
        sweep = 0,
        sr = 1, // jelly bell: radial and vertical scale of its pulse
        sy = 1,
        y = f.mid + f.off * f.room * 0.18;
      if (kind === FISH) {
        beat = t * 3.2 + ph;
        orient(
          0,
          0,
          Math.sin(t * 0.27 + ph * 1.3) * 0.12,
          heading + Math.sin(t * 0.35 + ph) * 0.55,
          0,
        );
      } else if (kind === RAY) {
        beat = t * 1.4 + ph;
        y += Math.sin(t * 0.3 + ph) * f.room * 0.08;
        orient(
          0,
          Math.sin(t * 0.25 + ph + 1) * 0.3,
          Math.sin(t * 0.2 + ph) * 0.08,
          heading + Math.sin(t * 0.25 + ph) * 0.6,
          -0.75,
        );
      } else if (kind === TURTLE) {
        beat = t * 1.1 + ph;
        const a = 0.55 * Math.sin(beat),
          b = 0.25 * Math.sin(beat + 1);
        fs = Math.sin(a);
        fc = Math.cos(a);
        rs = Math.sin(b);
        rc = Math.cos(b);
        sweep = 0.12 * Math.cos(beat);
        y += Math.sin(t * 0.3 + ph) * f.room * 0.08;
        orient(
          0,
          Math.sin(t * 0.3 + ph) * 0.1,
          Math.sin(t * 0.22 + ph) * 0.1,
          heading + Math.sin(t * 0.3 + ph) * 0.45,
          -0.75,
        );
      } else {
        beat = t * 1.6 + ph;
        const p = Math.sin(beat);
        sr = 1 + 0.12 * p;
        sy = 1 - 0.1 * p;
        y += Math.sin(t * 0.4 + ph) * f.room * 0.06;
        orient(
          t * 0.15 + ph,
          Math.sin(t * 0.4 + ph) * 0.08,
          -f.dir * 0.15,
          0,
          -0.3,
        );
      }
      // Stay inside the band, or centered in it when it is too small.
      const lo = f.mid - f.room / 2 + (REACH[kind * 2] * len) / 2,
        hi = f.mid + f.room / 2 - (REACH[kind * 2 + 1] * len) / 2;
      y = lo <= hi ? Math.min(Math.max(y, lo), hi) : (lo + hi) / 2;
      const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = M;
      const k = (len * D) / 2;
      const kx = k / cw,
        ky = k / line,
        col = f.x / cw,
        row = y / line;
      const pts = f.pts;
      for (let i = 0; i < pts.length; i += STRIDE) {
        let x = pts[i],
          py = pts[i + 1],
          z = pts[i + 2],
          nx = pts[i + 3],
          ny = pts[i + 4],
          nz = pts[i + 5];
        const u = pts[i + 6],
          part = pts[i + 8];
        if (kind === FISH) {
          // Swimming wave: grows toward the tail.
          z += Math.sin(beat - u * 3) * 0.16 * u * u;
        } else if (kind === RAY) {
          if (part === BODY) {
            // Wingbeat, lagging toward the tips.
            const f2 = 0.4 * Math.sin(beat - (u < 0 ? -u : u) * 2);
            py += f2 * u * u;
            nz -= ((f2 * 2 * u) / 1.5) * ny;
          } else z += Math.sin(beat - u * 4) * 0.06 * u;
        } else if (kind === TURTLE) {
          if (part !== BODY) {
            // Flippers stroke up and down around the shoulder.
            const front = part === FRONT,
              z0 = front ? 0.4 : 0.3,
              zs = z > 0 ? z0 : -z0,
              dz = z - zs,
              s = (z > 0 ? 1 : -1) * (front ? fs : rs),
              c = front ? fc : rc;
            const y1 = py * c + dz * s;
            z = zs + dz * c - py * s;
            py = y1;
            const n1 = ny * c + nz * s;
            nz = nz * c - ny * s;
            ny = n1;
            if (front) x += sweep * (dz < 0 ? -dz : dz);
          }
        } else if (part === BODY) {
          x *= sr;
          z *= sr;
          py = 0.45 + (py - 0.45) * sy;
        } else {
          // Tentacles follow the rim at the top and trail in waves below.
          const g = u < 1 ? 1 + (sr - 1) * (1 - u) : 1;
          const x0 = x;
          x = x * g + Math.sin(beat * 0.6 - u * 2.5 + z * 4) * 0.12 * u;
          z = z * g + Math.cos(beat * 0.5 - u * 2 + x0 * 4) * 0.08 * u;
        }
        const X = m0 * x + m1 * py + m2 * z,
          Y = m3 * x + m4 * py + m5 * z,
          Z = m6 * x + m7 * py + m8 * z;
        const ooz = 1 / (D + Z);
        const xp = (col + kx * ooz * X) | 0;
        if (xp < 0 || xp >= cols) continue;
        const yp = (row - ky * ooz * Y) | 0;
        if (yp < 0 || yp >= rows) continue;
        const c = yp * cols + xp;
        // Larger creatures are nearer, so depth is scaled by size.
        const v = ooz * len;
        if (v <= zbuf[c] || !keep[c]) continue;
        zbuf[c] = v;
        // Light from above and in front, as on the Donuts.
        const NY = m3 * nx + m4 * ny + m5 * nz,
          NZ = m6 * nx + m7 * ny + m8 * nz;
        let L = (NY - NZ) * Math.SQRT1_2;
        const m = pts[i + 7];
        if (m > 0) L = (L < 0 ? -L : L) * m;
        else if (m < 0) L *= -m;
        const g = L > 0 ? Math.min((L * (LAST + 1)) | 0, LAST) : 0;
        code[c] = RAMPC[g];
        const tn = g < 3 ? 0 : g < 6 ? 1 : g < 9 ? 2 : 3;
        tone[c] = keep[c] === 1 ? rim[base + tn] : base + tn;
      }
      // An eye on the side facing the viewer, where the body is in front.
      const eye = EYES[kind];
      if (!eye) return;
      for (const side of [1, -1]) {
        const ex = eye[0],
          ey = eye[1],
          ez = eye[2] * side;
        const X = m0 * ex + m1 * ey + m2 * ez,
          Y = m3 * ex + m4 * ey + m5 * ez,
          Z = m6 * ex + m7 * ey + m8 * ez;
        const ooz = 1 / (D + Z);
        const xp = (col + kx * ooz * X) | 0,
          yp = (row - ky * ooz * Y) | 0;
        if (xp < 0 || xp >= cols || yp < 0 || yp >= rows) continue;
        const c = yp * cols + xp;
        if (keep[c] === 2 && ooz * len >= zbuf[c] * 0.995) {
          code[c] = EYE;
          tone[c] = base + 3;
        }
      }
    }

    return {
      fps: 24,
      fitsContent: true,

      resize(w, h) {
        grid.fit(w, h);
        const { cols, rows, line, box } = grid;
        zbuf = new Float32Array(cols * rows);

        // The open space above and below the content, larger one first;
        // with nothing shown, the top and bottom halves.
        bands = box
          ? [
              [0, Math.max(0, box.y0)],
              [Math.min(h, box.y1), h],
            ]
          : [
              [0, h / 2],
              [h / 2, h],
            ];
        bands.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));

        // Two creatures per band, one smaller. A re-fit keeps them swimming
        // where they are.
        if (!cast.length) {
          cast = [
            { band: 0, scale: 1, kind: -1 },
            { band: 1, scale: 0.9, kind: -1 },
            { band: 0, scale: 0.75, kind: -1 },
            { band: 1, scale: 0.7, kind: -1 },
          ];
          for (const f of cast) enter(f, true);
        } else for (const f of cast) place(f);

        if (!bubbles) {
          bubbles = new Float32Array(BUBBLES * 4);
          for (let i = 0; i < BUBBLES; i++) {
            bubbles[i * 4] = rand(0, cols);
            bubbles[i * 4 + 1] = rand(0, rows);
            bubbles[i * 4 + 2] = rand(1, 3);
            bubbles[i * 4 + 3] = rand(0, TAU);
          }
        }

        // Short seaweed every 10–26 columns along the bottom.
        const room = box ? Math.max(0, rows - Math.ceil(box.y1 / line)) : rows;
        const maxH = Math.max(3, Math.min(8, room - 1));
        weed = [];
        for (let c = 3, k = 0; c < cols - 1; k++) {
          weed.push([
            c,
            1 + Math.round(hash(k + 31) * (maxH - 1)),
            hash(k) * TAU,
          ]);
          c += 10 + Math.round(hash(k + 77) * 16);
        }
      },

      draw(t, dt) {
        grid.clear();
        zbuf.fill(0);
        const { cols, rows, cw } = grid;
        const w = cols * cw;

        for (let i = 0; i < BUBBLES; i++) {
          const o = i * 4;
          let y = (bubbles[o + 1] -= bubbles[o + 2] * dt);
          if (y < -1) {
            y = bubbles[o + 1] = rows + rand(0, 6);
            bubbles[o] = rand(0, cols);
          }
          const x = Math.round(bubbles[o] + Math.sin(t * 1.6 + bubbles[o + 3]));
          grid.put(x, y | 0, y < rows * 0.4 ? 111 : 46, 0); // o .
        }

        for (let i = 0; i < weed.length; i++) {
          const [c, tall, ph] = weed[i];
          for (let k = 0; k < tall; k++) {
            const s = Math.sin(t * 1.1 + ph - k * 0.55);
            const dx = Math.round(s * Math.min(1, k * 0.3));
            grid.put(c + dx, rows - 1 - k, s > 0 ? 41 : 40, GREEN + 1); // ) (
          }
        }

        for (const f of cast) {
          f.x += f.dir * f.speed * f.len * dt;
          if (f.dir > 0 ? f.x > w + f.len : f.x < -f.len) enter(f, false);
          drawCreature(f, t);
        }

        grid.paint();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Rain (setting "ripples"): ASCII rain over a pool, seen from the side.
  // Drops fall at three depths (far ones dim, short and slow) on a slowly
  // turning wind. Near drops splash where they land, sending ( ) ripples
  // along the water, or on top of the page content, which keeps the rain off
  // whatever is under it; far drops pass behind it.
  // ---------------------------------------------------------------------------
  function Rain() {
    const grid = AsciiGrid({
      fontPx: 14,
      line: 16,
      tones: [
        "rgba(170, 195, 220, 0.16)", // far rain, deep water
        "rgba(170, 195, 220, 0.3)", // mid rain
        "rgba(200, 220, 240, 0.5)", // near rain
        "rgba(150, 190, 225, 0.4)", // water surface
        "rgba(225, 238, 250, 0.7)", // splashes
      ],
      rimTones: [0, 0, 1, 1, 1],
    });
    const codes = (s) => Uint16Array.from(s, (ch) => ch.charCodeAt(0));
    const [DOT, BACK, SLASH, OPEN, CLOSE, TILDE, DASH] = codes(".\\/()~-");
    // Per depth, far to near: trail glyphs from the head up, speed range in
    // rows per second, and how often a new drop is that deep.
    const TRAIL = ["'", "|'", "||'"].map(codes);
    const SPEED = [
      [12, 16],
      [20, 26],
      [30, 38],
    ];
    const SHARE = [0.5, 0.8];
    const SPLASHES = 48;
    const WATER_LIFE = 1.3; // seconds a ripple spreads
    const ROOF_LIFE = 0.35;
    const sx = new Int16Array(SPLASHES);
    const sy = new Int16Array(SPLASHES);
    const sa = new Float32Array(SPLASHES).fill(Infinity); // age; free: Infinity
    const sw = new Uint8Array(SPLASHES); // 1 on water, 0 on the content

    let n = 0,
      dx, // per drop: column of the head
      dy, // per drop: row of the head
      dv, // per drop: speed, rows per second
      dd, // per drop: depth, 0 (far) to 2 (near)
      next = 0, // splash slot to reuse
      surf = 0, // row of the water surface
      wind = 0.12; // columns moved per row fallen

    function drop(i, anywhere) {
      const r = Math.random();
      const d = r < SHARE[0] ? 0 : r < SHARE[1] ? 1 : 2;
      dd[i] = d;
      dv[i] = SPEED[d][0] + Math.random() * (SPEED[d][1] - SPEED[d][0]);
      dy[i] = anywhere ? Math.random() * surf : -Math.random() * 8;
      // The wind carries drops right, so some start left of the screen.
      dx[i] = Math.random() * (grid.cols + surf * 0.25) - surf * 0.25;
    }

    function splash(c, r, water, age = 0) {
      const k = next;
      next = (next + 1) % SPLASHES;
      sx[k] = c;
      sy[k] = r;
      sa[k] = age;
      sw[k] = water ? 1 : 0;
    }

    return {
      fps: 24,
      fitsContent: true,

      resize(w, h) {
        grid.fit(w, h);
        const { cols, rows } = grid;
        surf = rows - Math.max(3, Math.round(rows * 0.14));
        n = Math.min(560, Math.round((cols * surf) / 28));
        dx = new Float32Array(n);
        dy = new Float32Array(n);
        dv = new Float32Array(n);
        dd = new Uint8Array(n);
        for (let i = 0; i < n; i++) drop(i, true);
        // Ripples already spreading, so a still frame looks complete.
        sa.fill(Infinity);
        for (let k = 0; k < 10; k++)
          splash(
            (Math.random() * cols) | 0,
            surf,
            true,
            Math.random() * WATER_LIFE,
          );
      },

      draw(t, dt) {
        const { cols, rows, keep } = grid;
        wind = 0.12 + 0.08 * Math.sin(t * 0.07);
        grid.clear();

        // Water: a wavy surface over sparse, drifting glints.
        for (let c = 0; c < cols; c++) {
          const v =
            Math.sin(c * 0.35 + t * 1.3) + 0.6 * Math.sin(c * 0.13 - t * 0.7);
          grid.put(c, surf, v > 0.8 ? TILDE : DASH, 3);
          for (let r = surf + 1; r < rows; r++) {
            const g =
              Math.sin(c * 0.23 + r * 1.9 + t * 0.5) *
              Math.sin(c * 0.071 - t * 0.35 + r * 0.7);
            if (g > 0.5) grid.put(c, r, g > 0.75 ? TILDE : DASH, 0);
          }
        }

        // Drops.
        for (let i = 0; i < n; i++) {
          const d = dd[i];
          dy[i] += dv[i] * dt;
          dx[i] += dv[i] * dt * wind;
          const r = Math.floor(dy[i]);
          const c = Math.round(dx[i]);
          const seen = c >= 0 && c < cols;
          if (r >= surf) {
            if (d && seen) splash(c, surf, true);
            drop(i, false);
            continue;
          }
          if (d && seen && r >= 0 && keep[r * cols + c] === 0) {
            // Fast drops skip rows: splash on the first covered one.
            let top = r;
            while (top > 0 && keep[(top - 1) * cols + c] === 0) top--;
            if (top > 0) splash(c, top - 1, false);
            drop(i, false);
            continue;
          }
          const trail = TRAIL[d];
          for (let k = 0; k < trail.length; k++)
            grid.put(Math.round(dx[i] - k * wind), r - k, trail[k], d);
        }

        // Splashes: a \ / crown, then droplets, and on water a ripple.
        for (let k = 0; k < SPLASHES; k++) {
          const a = (sa[k] += dt);
          if (a >= (sw[k] ? WATER_LIFE : ROOF_LIFE)) continue;
          const c = sx[k];
          const r = sy[k];
          const up = sw[k] ? r - 1 : r;
          if (a < 0.14) {
            grid.put(c - 1, up, BACK, 4);
            grid.put(c + 1, up, SLASH, 4);
          } else if (a < 0.32) {
            grid.put(c - 2, up, DOT, 4);
            grid.put(c + 2, up, DOT, 4);
          }
          if (sw[k]) {
            const s = 1 + ((a * 4) | 0);
            const tn = a < 0.5 ? 4 : 3;
            grid.put(c - s, r, OPEN, tn);
            grid.put(c + s, r, CLOSE, tn);
          }
        }

        grid.paint();
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Blocks (after omarchy.org): a grid of square pixels in shades of green,
  // dense toward the edges and clear in the middle, flickering on and off as
  // slow waves and per-cell twinkles cross a threshold.
  // ---------------------------------------------------------------------------
  function Blocks() {
    const PITCH = 20;
    const CELL = 10;
    // Dim to bright; the dim shades show most often.
    const SHADES = [
      "rgb(57, 72, 46)",
      "rgb(103, 133, 73)",
      "rgb(158, 206, 106)",
      "rgb(187, 221, 151)",
      "rgb(218, 236, 198)",
    ];
    const NS = SHADES.length;
    const ON = 0.62; // field value where a cell lights up
    const STEP = 0.17; // field range per shade

    let w = 0,
      h = 0,
      cols = 0,
      rows = 0,
      ox = 0,
      oy = 0,
      edge, // per cell: squared distance from the center, 0..~1.4
      phase, // per cell: twinkle phase
      rate, // per cell: twinkle speed
      shade; // per cell: shade index this frame, -1 when off

    return {
      fps: 12,

      resize(W, H) {
        w = W;
        h = H;
        cols = Math.ceil(w / PITCH) + 1;
        rows = Math.ceil(h / PITCH) + 1;
        ox = (w - (cols - 1) * PITCH - CELL) / 2;
        oy = (h - (rows - 1) * PITCH - CELL) / 2;
        const n = cols * rows;
        edge = new Float32Array(n);
        phase = new Float32Array(n);
        rate = new Float32Array(n);
        shade = new Int8Array(n);
        const hw = w / 2,
          hh = h / 2;
        for (let r = 0, i = 0; r < rows; r++) {
          const dy = (oy + r * PITCH + CELL / 2 - hh) / hh;
          for (let c = 0; c < cols; c++, i++) {
            const dx = (ox + c * PITCH + CELL / 2 - hw) / hw;
            const e = Math.hypot(dx, dy * 1.1) / 1.25;
            edge[i] = e * e;
            phase[i] = Math.random() * TAU;
            rate[i] = 0.6 + Math.random() * 1.8;
          }
        }
      },

      draw(t) {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);

        const ta = t * 0.5,
          tb = t * 0.3,
          tc = t * 0.37;
        for (let r = 0, i = 0; r < rows; r++) {
          const bend = Math.sin(r * 0.17 - tb) * 1.5;
          for (let c = 0; c < cols; c++, i++) {
            const wave =
              Math.sin(c * 0.23 + ta + bend) *
              Math.sin(r * 0.19 - tc + c * 0.05);
            const v =
              edge[i] * 0.78 +
              wave * 0.22 +
              Math.sin(t * rate[i] + phase[i]) * 0.18;
            if (v < ON) shade[i] = -1;
            else {
              const s = ((v - ON) / STEP) | 0;
              shade[i] = s < NS ? s : NS - 1;
            }
          }
        }

        // One path and one fill per shade.
        for (let s = 0; s < NS; s++) {
          ctx.beginPath();
          for (let r = 0, i = 0; r < rows; r++) {
            const y = oy + r * PITCH;
            for (let c = 0; c < cols; c++, i++)
              if (shade[i] === s) ctx.rect(ox + c * PITCH, y, CELL, CELL);
          }
          ctx.fillStyle = SHADES[s];
          ctx.fill();
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Voxel: a blocky night landscape seen from the side. Grass, dirt and stone
  // blocks with ore, trees and pools scroll slowly past dim hills, under a
  // square moon and drifting block clouds. Terrain and hills are drawn into
  // offscreen strips a screen and a bit wide, so a frame is a few drawImage
  // calls; a strip is rebuilt only when the view scrolls past its end.
  // ---------------------------------------------------------------------------
  function Voxel() {
    const B = 16; // block side, CSS px
    const TP = 4; // texture pixels per block side
    const HB = 8; // hill block side: smaller reads as farther away
    const CB = 8; // cloud cell side
    const EXTRA = 48; // spare columns in each strip
    const SPEED = 7; // terrain scroll, px per second
    const HILL = 0.4; // hill scroll relative to the terrain
    const CLOUD = 11; // cloud drift, px per second
    const SHADOWS = 7; // depth shading steps below the surface
    const seed = (Math.random() * 1e6) | 0;

    // Integer hash of two ints to [0, 1), and smooth 1D value noise, -1..1.
    const rnd = (a, b) => {
      let x = Math.imul(a ^ seed, 374761393) + Math.imul(b, 668265263);
      x = Math.imul(x ^ (x >>> 13), 1274126177);
      return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    };
    const noise = (x, k) => {
      const i = Math.floor(x);
      const f = x - i;
      const a = rnd(i, k);
      return (a + (rnd(i + 1, k) - a) * f * f * (3 - 2 * f)) * 2 - 1;
    };
    const canvasOf = (cw, ch) => {
      const c = document.createElement("canvas");
      c.width = cw;
      c.height = ch;
      return c;
    };

    // Block textures: TP x TP pixels, a few variants per kind, drawn scaled
    // up with smoothing off.
    const [GRASS, DIRT, STONE, COAL, ORE, GEM, LOG, LEAVES] = [
      0, 1, 2, 3, 4, 5, 6, 7,
    ];
    const KINDS = 8;
    const VARIANTS = 3;
    const PAL = {
      grass: ["#3d6b2a", "#477a31", "#335c24"],
      dirt: ["#5b3f29", "#4e3522", "#674a30"],
      stone: ["#4b4e56", "#41444b", "#565a62"],
      log: ["#4c3620", "#3d2b19", "#5a412a"],
      leaves: ["#2d5b28", "#254c21", "#356b2f", "#18321a"],
    };
    const SPECK = { [COAL]: "#17181c", [ORE]: "#c08f5e", [GEM]: "#62d6d2" };
    const pick = (pal, r) => pal[(r * pal.length) | 0];
    const tiles = [];
    for (let id = 0; id < KINDS; id++)
      for (let v = 0; v < VARIANTS; v++) {
        const c = canvasOf(TP, TP);
        const g = c.getContext("2d");
        const k = id * 101 + v * 7;
        for (let y = 0; y < TP; y++)
          for (let x = 0; x < TP; x++) {
            const p = y * TP + x;
            const r = rnd(k, p);
            const r2 = rnd(k, p + 50);
            let col;
            if (id === GRASS)
              col =
                y === 0 || (y === 1 && r < 0.5)
                  ? pick(PAL.grass, r2)
                  : pick(PAL.dirt, r2);
            else if (id === DIRT) col = pick(PAL.dirt, r2);
            else if (id === LOG) col = PAL.log[(x % 2) + (r < 0.25 ? 1 : 0)];
            else if (id === LEAVES) col = pick(PAL.leaves, r2);
            else
              col = id !== STONE && r < 0.3 ? SPECK[id] : pick(PAL.stone, r2);
            g.fillStyle = col;
            g.fillRect(x, y, 1, 1);
          }
        tiles.push(c);
      }

    // The moon and its halo, pre-rendered.
    const MOON = 48;
    const HALO = 28;
    const moon = canvasOf(MOON + HALO * 2, MOON + HALO * 2);
    {
      const g = moon.getContext("2d");
      g.fillStyle = "rgba(220, 226, 200, 0.018)";
      g.fillRect(0, 0, moon.width, moon.height);
      g.fillStyle = "rgba(220, 226, 200, 0.03)";
      g.fillRect(HALO / 2, HALO / 2, MOON + HALO, MOON + HALO);
      g.fillStyle = "#d8dbc6";
      g.fillRect(HALO, HALO, MOON, MOON);
      g.fillStyle = "#b6b9a4";
      const cell = MOON / 8;
      for (const [cx, cy] of [
        [2, 1],
        [5, 2],
        [1, 4],
        [4, 5],
        [5, 5],
        [6, 4],
        [2, 6],
      ])
        g.fillRect(HALO + cx * cell, HALO + cy * cell, cell, cell);
    }

    let w = 0,
      h = 0,
      snap = 1, // device pixels per CSS pixel, for crisp scroll offsets
      cols = 0, // terrain columns on screen
      hcols = 0, // hill columns on screen
      base = 0, // terrain surface level, blocks above the bottom
      amp = 0, // terrain surface swing, blocks
      sea = 0, // water level, blocks
      hbase = 0, // hill level, hill blocks
      tcv, // terrain strip
      tg,
      t0 = 0, // first world column in the terrain strip
      hcv, // hill strip
      hg,
      h0 = 0, // first world column in the hill strip
      sky,
      mx = 0,
      my = 0,
      starX,
      starY,
      starP,
      starR,
      clouds = [],
      cloudX,
      cloudY;
    const shadow = makeBuckets(SHADOWS);
    const starB = makeBuckets(3);
    const origin = ((rnd(1, 1) * 4096) | 0) * B; // where in the world we begin

    const surface = (c) =>
      Math.round(
        base + amp * (noise(c / 18, 1) * 0.75 + noise(c / 6, 2) * 0.25),
      );

    function block(g, id, c, r, x, y) {
      const v = (rnd(c, r + 2000) * VARIANTS) | 0;
      g.drawImage(tiles[id * VARIANTS + v], x, y, B, B);
    }

    function buildTerrain(c0) {
      t0 = c0;
      const H = tcv.height;
      const n = tcv.width / B;
      const g = tg;
      g.clearRect(0, 0, tcv.width, H);
      g.imageSmoothingEnabled = false;
      clearBuckets(shadow);
      for (let i = 0; i < n; i++) {
        const c = c0 + i;
        const x = i * B;
        const s = surface(c);
        const dirt = 3 + ((rnd(c, 3) * 2) | 0);
        for (let r = 0; r < s; r++) {
          const d = s - 1 - r; // depth below the surface block
          const y = H - (r + 1) * B;
          let id = STONE;
          if (d === 0) id = s < sea ? DIRT : GRASS;
          else if (d < dirt) id = DIRT;
          else {
            const p = rnd(c, r + 1000);
            if (p < 0.05) id = COAL;
            else if (p < 0.075) id = ORE;
            else if (d > 5 && p < 0.088) id = GEM;
          }
          block(g, id, c, r, x, y);
          if (d > 0) shadow[Math.min(SHADOWS, d) - 1].push(x, y);
        }
        if (s < sea) {
          g.fillStyle = "rgba(40, 80, 160, 0.6)";
          g.fillRect(x, H - sea * B, B, (sea - s) * B);
          g.fillStyle = "rgba(110, 160, 230, 0.5)";
          g.fillRect(x, H - sea * B, B, B / TP);
        }
      }
      // Deeper blocks get darker.
      for (let k = 0; k < SHADOWS; k++) {
        const b = shadow[k];
        if (!b.length) continue;
        g.beginPath();
        for (let j = 0; j < b.length; j += 2) g.rect(b[j], b[j + 1], B, B);
        g.fillStyle = `rgba(0, 0, 0, ${(k + 1) * 0.1})`;
        g.fill();
      }
      // Trees: at most one per 7 columns, so they never stand in a clump.
      const last = Math.floor((c0 + n + 3) / 7);
      for (let k = Math.floor((c0 - 3) / 7); k <= last; k++) {
        if (rnd(k, 7) > 0.5) continue;
        const c = k * 7 + 1 + ((rnd(k, 8) * 5) | 0);
        const s = surface(c);
        if (s <= sea) continue;
        const top = s + 3 + ((rnd(k, 9) * 2) | 0); // first row above the trunk
        const x = (c - c0) * B;
        for (let r = s; r < top; r++) block(g, LOG, c, r, x, H - (r + 1) * B);
        for (let r = top - 2; r <= top + 1; r++) {
          const reach = r < top ? 2 : 1;
          for (let dx = -reach; dx <= reach; dx++) {
            if (dx === 0 && r < top) continue; // trunk shows through
            if (r > top && dx !== 0 && rnd(c + dx, r) < 0.5) continue;
            if (Math.abs(dx) === 2 && rnd(c + dx, r + 50) < 0.35) continue;
            block(g, LEAVES, c + dx, r, x + dx * B, H - (r + 1) * B);
          }
        }
      }
    }

    function buildHills(c0) {
      h0 = c0;
      const H = hcv.height;
      const n = hcv.width / HB;
      const g = hg;
      g.clearRect(0, 0, hcv.width, H);
      for (let i = 0; i < n; i++) {
        const c = c0 + i;
        const hh = Math.round(
          hbase + 8 * (noise(c / 30, 3) * 0.7 + noise(c / 9, 4) * 0.3),
        );
        g.fillStyle = "#0a0e1a";
        g.fillRect(i * HB, H - hh * HB, HB, hh * HB);
        g.fillStyle = "#18213a";
        g.fillRect(i * HB, H - hh * HB, HB, HB);
      }
    }

    function makeCloud(k) {
      const n = 5 + ((rnd(k, 20) * 7) | 0); // cells wide
      const c = canvasOf(n * CB, 3 * CB);
      const g = c.getContext("2d");
      const a = 1 + ((rnd(k, 21) * 2) | 0);
      const b = 1 + ((rnd(k, 22) * 2) | 0);
      const t = a + ((rnd(k, 23) * 2) | 0);
      g.fillStyle = "rgba(190, 200, 230, 0.08)";
      g.fillRect(0, 2 * CB, n * CB, CB);
      g.fillStyle = "rgba(190, 200, 230, 0.11)";
      g.fillRect(a * CB, CB, (n - a - b) * CB, CB);
      g.fillRect(t * CB, 0, Math.max(1, n - t - b - 1) * CB, CB);
      return c;
    }

    return {
      fps: 24,

      resize(W, H, dpr) {
        w = W;
        h = H;
        snap = dpr;
        cols = Math.ceil(w / B) + 1;
        hcols = Math.ceil(w / HB) + 1;
        base = Math.max(6, Math.round((h * 0.17) / B));
        amp = Math.max(2, Math.round(base * 0.35));
        sea = Math.round(base - amp * 0.4);
        hbase = (base + amp) * 2 + 4;
        tcv = canvasOf((cols + EXTRA) * B, (base + amp + 8) * B);
        tg = tcv.getContext("2d");
        t0 = -Infinity;
        hcv = canvasOf((hcols + EXTRA) * HB, (hbase + 9) * HB);
        hg = hcv.getContext("2d");
        h0 = -Infinity;

        sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, theme.bg);
        sky.addColorStop(1, "#111a33");
        mx = Math.round(w * 0.8 - moon.width / 2);
        my = Math.round(h * 0.1);

        const ns = Math.min(140, ((w * h * 0.5) / 9000) | 0);
        starX = new Float32Array(ns);
        starY = new Float32Array(ns);
        starP = new Float32Array(ns);
        starR = new Float32Array(ns);
        for (let i = 0; i < ns; i++) {
          starX[i] = Math.floor((Math.random() * w) / 2) * 2;
          starY[i] = Math.floor((Math.random() * h * 0.55) / 2) * 2;
          starP[i] = Math.random() * TAU;
          starR[i] = 0.4 + Math.random() * 1.4;
        }

        const nc = Math.ceil(w / 260) + 2;
        clouds = [];
        cloudX = new Float32Array(nc);
        cloudY = new Float32Array(nc);
        for (let i = 0; i < nc; i++) {
          clouds.push(makeCloud(i));
          cloudX[i] = Math.random() * (w + 300);
          cloudY[i] = Math.round((h * (0.05 + Math.random() * 0.27)) / CB) * CB;
        }
      },

      draw(t) {
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        clearBuckets(starB);
        for (let i = 0; i < starX.length; i++) {
          const k = ((Math.sin(t * starR[i] + starP[i]) + 1) * 1.5) | 0;
          starB[k > 2 ? 2 : k].push(starX[i], starY[i]);
        }
        for (let k = 0; k < 3; k++) {
          const b = starB[k];
          ctx.beginPath();
          for (let j = 0; j < b.length; j += 2) ctx.rect(b[j], b[j + 1], 2, 2);
          ctx.fillStyle = `rgba(${theme.starRgb}, ${0.25 + k * 0.3})`;
          ctx.fill();
        }

        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(moon, mx, my);

        const span = w + 300;
        for (let i = 0; i < clouds.length; i++) {
          const x = ((((cloudX[i] - t * CLOUD) % span) + span) % span) - 240;
          ctx.drawImage(clouds[i], Math.round(x), cloudY[i]);
        }

        const crisp = (v) => Math.round(v * snap) / snap;
        const oh = (origin + t * SPEED) * HILL;
        const hc = Math.floor(oh / HB);
        if (hc < h0 || hc > h0 + EXTRA - 1) buildHills(hc);
        ctx.drawImage(hcv, crisp(h0 * HB - oh), h - hcv.height);

        const o = origin + t * SPEED;
        const tc = Math.floor(o / B);
        if (tc < t0 || tc > t0 + EXTRA - 1) buildTerrain(tc);
        ctx.drawImage(tcv, crisp(t0 * B - o), h - tcv.height);
        ctx.imageSmoothingEnabled = true;
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Engine
  // ---------------------------------------------------------------------------
  // Blank canvas under a custom image: one frame, then the loop stays off.
  function Plain() {
    let w = 0,
      h = 0;
    return {
      still: true,
      resize(cw, ch) {
        w = cw;
        h = ch;
      },
      draw() {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);
      },
    };
  }

  const SCENES = {
    particles: Particles,
    ripples: Rain,
    space: Space,
    orbs: Orbs,
    circuit: Circuit,
    waves: Waves,
    ascii: Ascii,
    "ascii-dark": () => Ascii(true),
    blocks: Blocks,
    donuts: Donuts,
    fishes: Fishes,
    bigfish: BigFish,
    sealife: SeaLife,
    voxel: Voxel,
    plain: Plain,
  };

  let scene = null,
    sceneName = "",
    dprScale = 1, // backing-store pixels per CSS pixel for the current scene
    raf = 0,
    last = 0,
    lastDraw = 0,
    clock = 0; // scene time in seconds (advances only while running)

  function size() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    dprScale = scene.scale ?? dpr;
    const w = window.innerWidth,
      h = window.innerHeight;
    canvas.width = Math.max(1, Math.round(w * dprScale));
    canvas.height = Math.max(1, Math.round(h * dprScale));
    ctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);
    scene.resize(w, h, dpr);
  }

  function render(dt) {
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    scene.draw(clock, dt);
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    const fps = scene.fps;
    // Small tolerance so a 30fps cap on a 60Hz display hits every other frame.
    if (fps && lastDraw && t - lastDraw < 1000 / fps - 2) return;
    const dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
    last = t;
    lastDraw = t;
    clock += dt;
    render(dt);
  }

  function start() {
    if (raf || reduceMotion || document.hidden || scene.still) return;
    last = lastDraw = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function use(name) {
    if (!SCENES[name]) name = "particles";
    if (name === sceneName) return;
    sceneName = name;
    readTheme(); // the ascii setting swaps --scene-* for light values
    scene = SCENES[name]();
    clock = reduceMotion ? 10 : 0; // a still frame from mid-animation
    size();
    render(0);
  }

  let resizeTimer = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        size();
        render(0);
      }, 100);
    },
    { passive: true },
  );

  // Scenes that keep clear of the page content (fitsContent) re-fit when it
  // changes size: tiles added or removed, a section shown or hidden.
  const refit = new ResizeObserver(() => {
    if (!scene?.fitsContent) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      size();
      render(0);
    }, 100);
  });
  for (const el of document.querySelectorAll("main.stack > *"))
    refit.observe(el);

  document.addEventListener("visibilitychange", () => {
    document.hidden ? stop() : start();
  });

  // ---------------------------------------------------------------------------
  // Custom image: picked by the user, downscaled and kept device-locally in
  // IndexedDB (too big for sync, and works without chrome.* too). Only the
  // "image" setting syncs; a device without its own image shows particles.
  // ---------------------------------------------------------------------------
  const img = document.getElementById("bg-img");
  const IMAGE_KEY = "bgImage";
  let dbp = null;
  function db() {
    dbp ??= new Promise((res, rej) => {
      const r = indexedDB.open("starp", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idb(mode, op) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction("kv", mode);
      const req = op(t.objectStore("kv"));
      t.oncomplete = () => res(req.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }

  // Big enough to cover the screen at its device pixel ratio in either
  // orientation, re-encoded so the stored copy is small and quick to decode.
  async function prepare(file) {
    const bmp = await createImageBitmap(file);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const side = Math.max(screen.width, screen.height) * dpr;
    const k = Math.min(
      1,
      side / Math.min(bmp.width, bmp.height),
      Math.sqrt(16e6 / (bmp.width * bmp.height)),
    );
    const w = Math.max(1, Math.round(bmp.width * k)),
      h = Math.max(1, Math.round(bmp.height * k));
    const c = new OffscreenCanvas(w, h);
    c.getContext("2d").drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return c.convertToBlob({ type: "image/webp", quality: 0.9 });
  }

  let wanted = "", // the background setting being shown
    imageUrl = "",
    hasImage = null, // null until the first lookup settles
    loadSeq = 0;

  function hideImage() {
    img.classList.remove("shown");
    img.hidden = true;
    img.removeAttribute("src");
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = "";
  }

  async function showImage() {
    const seq = ++loadSeq;
    const blob = await idb("readonly", (s) => s.get(IMAGE_KEY)).catch(
      () => undefined,
    );
    hasImage = blob instanceof Blob;
    if (seq !== loadSeq || wanted !== "image") return;
    if (!hasImage) {
      hideImage();
      use("particles");
      start();
      return;
    }
    const url = URL.createObjectURL(blob);
    img.src = url;
    img.hidden = false;
    await img.decode().catch(() => {});
    if (seq !== loadSeq) return URL.revokeObjectURL(url);
    if (imageUrl && imageUrl !== url) URL.revokeObjectURL(imageUrl);
    imageUrl = url;
    img.classList.add("shown");
    use("plain");
    stop();
  }

  function choose(name) {
    wanted = name;
    // The current scene keeps running until the image fades in over it.
    if (name === "image") return void showImage();
    loadSeq++;
    hideImage();
    use(name);
    start();
  }

  // Other open tabs pick up a newly chosen image.
  const channel =
    "BroadcastChannel" in window ? new BroadcastChannel("starp") : null;
  if (channel)
    channel.onmessage = (e) => {
      if (e.data !== IMAGE_KEY) return;
      hasImage = true;
      if (wanted === "image") showImage();
    };

  if (window.Starp)
    Starp.bgImage = {
      get has() {
        return hasImage;
      },
      // Stores the file as the background image and switches to it.
      async set(file) {
        const blob = await prepare(file);
        await idb("readwrite", (s) => s.put(blob, IMAGE_KEY));
        hasImage = true;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel
        channel?.postMessage(IMAGE_KEY);
        if (Starp.background === "image") showImage();
        else Starp.setSetting("background", "image");
      },
    };

  readTheme();
  wanted = window.Starp ? Starp.background : "particles";
  if (wanted === "image") {
    // Blank until the image is read, rather than a flash of another scene.
    use("plain");
    showImage();
  } else {
    use(wanted);
    // So the panel knows whether picking "Image" needs a file first.
    requestIdleCallback(() => {
      idb("readonly", (s) => s.count(IMAGE_KEY))
        .then((n) => (hasImage ??= n > 0))
        .catch(() => (hasImage ??= false));
    });
  }
  if (window.Starp)
    Starp.onSettings(() => {
      if (Starp.background !== wanted) choose(Starp.background);
    });
  start();
})();
