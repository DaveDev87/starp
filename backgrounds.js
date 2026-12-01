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
  // Ripples ("Rain"): light rain on a still swamp, seen straight from above.
  // The water, duckweed and reeds are a static texture baked once per resize;
  // each frame is one blit, a few batched ring strokes, the lily sprites and
  // a handful of fireflies.
  // ---------------------------------------------------------------------------
  function Ripples() {
    const POOL = 32; // max live drops
    const LIFE = 5; // seconds a drop's rings stay visible
    const SPEED = 24; // ring growth, px per second
    const RINGS = 2; // concentric rings per drop
    const GAP = 0.6; // seconds between rings of one drop
    const OFF = 0.7; // light/shadow offset that gives rings their relief
    const BUCKETS = 6;
    // Swamp palette, deep to shallow: dark, murky olive-teal water.
    const DEEP = [5, 10, 11];
    const MID = [12, 23, 22];
    const SILT = [26, 36, 28];
    const ALGAE = [20, 34, 18]; // green scum gathering near the banks
    const SKY = [36, 50, 58]; // faint reflection of an overcast sky
    const FLIES = 7;
    const buckets = makeBuckets(BUCKETS);
    const rx = new Float32Array(POOL);
    const ry = new Float32Array(POOL);
    // Free slots hold Infinity: LIFE itself rounds down in a Float32Array.
    const age = new Float32Array(POOL).fill(Infinity);
    const amp = new Float32Array(POOL);
    const bed = document.createElement("canvas");
    const seed = (Math.random() * 0x7fffffff) | 0;
    let w = 0,
      h = 0,
      rate = 1,
      spawnAcc = 0,
      lilies = null,
      swamp = null,
      glow = null;

    // Value noise on a hashed lattice: deterministic per page load, so the
    // texture keeps its shape when the window is resized.
    function hash(x, y) {
      let n = (x * 374761393 + y * 668265263 + seed) | 0;
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }
    function noise(x, y) {
      const xi = Math.floor(x),
        yi = Math.floor(y);
      let fx = x - xi,
        fy = y - yi;
      fx = fx * fx * (3 - 2 * fx);
      fy = fy * fy * (3 - 2 * fy);
      const a = hash(xi, yi),
        b = hash(xi + 1, yi),
        c = hash(xi, yi + 1),
        d = hash(xi + 1, yi + 1);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    }
    function fbm(x, y) {
      let s = 0,
        k = 0.5;
      for (let o = 0; o < 4; o++) {
        s += k * noise(x, y);
        x = x * 2.03 + 17.1;
        y = y * 2.03 + 9.7;
        k *= 0.5;
      }
      return s / 0.9375;
    }
    const smooth = (a, b, v) => {
      const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    // Seeded PRNG (mulberry32): baked details redraw identically on resize.
    function prng(a) {
      return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    // A point near the banks, away from the centered UI.
    function edgePoint() {
      let x, y;
      do {
        x = Math.random();
        y = Math.random();
      } while (Math.abs(x - 0.5) < 0.3 && Math.abs(y - 0.5) < 0.3);
      return [x, y];
    }

    function buildBed() {
      // Soft features only, so the noise is evaluated on a coarse grid (in
      // CSS pixels) and upscaled with smoothing.
      const S = 8;
      const lw = Math.ceil(w / S) + 1,
        lh = Math.ceil(h / S) + 1;
      const low = document.createElement("canvas");
      low.width = lw;
      low.height = lh;
      const lc = low.getContext("2d");
      const img = lc.createImageData(lw, lh);
      const d = img.data;
      for (let y = 0, p = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++, p += 4) {
          const u = (x * S) / 300,
            v = (y * S) / 300;
          // Domain warp: murky, organic patches instead of round blobs.
          const q = fbm(u, v);
          const depth = fbm(u + q * 1.6, v - q * 1.2 + 3.1);
          const sky = smooth(0.58, 0.82, fbm(u * 0.45 + 7.3, v * 0.45 - 2.4));
          const t1 = smooth(0.28, 0.6, depth);
          const t2 = smooth(0.6, 0.8, depth) * 0.6;
          // Algae: patchy, and only within a band along the banks.
          const bank = Math.min(x * S, w - x * S, y * S, h - y * S);
          const algae =
            (1 - smooth(40, 260, bank)) *
            smooth(0.42, 0.68, fbm(u * 1.7 + 11.2, v * 1.7 - 4.6));
          for (let c = 0; c < 3; c++) {
            let col = DEEP[c] + (MID[c] - DEEP[c]) * t1;
            col += (SILT[c] - col) * t2;
            col += (ALGAE[c] - col) * algae * 0.8;
            col += (SKY[c] - col) * sky * 0.3;
            d[p + c] = col;
          }
          d[p + 3] = 255;
        }
      }
      lc.putImageData(img, 0, 0);

      bed.width = canvas.width;
      bed.height = canvas.height;
      const bc = bed.getContext("2d");
      bc.setTransform(dprScale, 0, 0, dprScale, 0, 0);
      bc.imageSmoothingQuality = "high";
      bc.drawImage(low, 0, 0, lw * S, lh * S);

      // Fine speckle: suspended silt and surface grain.
      const T = 160;
      const tile = document.createElement("canvas");
      tile.width = tile.height = T;
      const tc = tile.getContext("2d");
      const g = tc.createImageData(T, T);
      for (let i = 0; i < g.data.length; i += 4) {
        const r = Math.random();
        const light = r > 0.5;
        g.data[i] = g.data[i + 1] = g.data[i + 2] = light ? 200 : 0;
        g.data[i + 3] = (light ? r - 0.5 : 0.5 - r) * 22;
      }
      tc.putImageData(g, 0, 0);
      bc.fillStyle = bc.createPattern(tile, "repeat");
      bc.fillRect(0, 0, w, h);

      paintDuckweed(bc);
      paintReeds(bc);

      // Darker toward the banks.
      const vg = bc.createRadialGradient(
        w / 2,
        h / 2,
        Math.min(w, h) * 0.25,
        w / 2,
        h / 2,
        Math.hypot(w, h) / 2,
      );
      vg.addColorStop(0, "rgba(0, 0, 0, 0)");
      vg.addColorStop(1, "rgba(0, 0, 0, 0.55)");
      bc.fillStyle = vg;
      bc.fillRect(0, 0, w, h);
    }

    // Static swamp details, placed once per page load: duckweed rafts around
    // the lily clusters and along the banks, reed clumps growing in from two
    // corners, and fireflies hovering near the edges.
    function makeSwamp() {
      const rand = (a, b) => a + Math.random() * (b - a);
      const seedOf = () => (Math.random() * 0x7fffffff) | 0;
      const weed = [];
      for (const l of lilies)
        if (!l.flower && !l.leaf && l.dx === 0 && l.dy === 0)
          weed.push({ fx: l.fx, fy: l.fy, r: rand(70, 120), seed: seedOf() });
      for (let i = 0; i < 2; i++) {
        const [fx, fy] = edgePoint();
        weed.push({ fx, fy, r: rand(50, 90), seed: seedOf() });
      }
      // Two different corners: bit 0 is the side, bit 1 top or bottom.
      const c0 = (Math.random() * 4) | 0;
      const c1 = (c0 + 1 + ((Math.random() * 3) | 0)) % 4;
      const reeds = [c0, c1]
        .map((c) => [c & 1, c >> 1])
        .map(([fx, fy]) => ({
          fx,
          fy,
          // Rooted just off screen, so only the blade tips reach in.
          dx: (fx ? 1 : -1) * rand(0, 12),
          dy: (fy ? 1 : -1) * rand(0, 12),
          reach: rand(170, 250),
          seed: seedOf(),
        }));
      const flies = [];
      for (let i = 0; i < FLIES; i++) {
        const [fx, fy] = edgePoint();
        flies.push({
          fx,
          fy,
          ax: rand(20, 50),
          ay: rand(15, 40),
          sx: rand(0.02, 0.05),
          sy: rand(0.02, 0.05),
          ph: rand(0, TAU),
          blink: rand(0.18, 0.32), // rad/s: a slow glow every ~25s
        });
      }
      return { weed, reeds, flies };
    }

    // Tiny floating leaves gathered in loose rafts.
    function paintDuckweed(bc) {
      const COLORS = ["74, 104, 50", "90, 120, 56", "60, 88, 44"];
      for (const p of swamp.weed) {
        const rnd = prng(p.seed);
        const g = () => rnd() + rnd() + rnd() - 1.5; // roughly gaussian
        const ang = rnd() * TAU,
          ca = Math.cos(ang),
          sa = Math.sin(ang);
        const cx = p.fx * w,
          cy = p.fy * h;
        const paths = COLORS.map(() => new Path2D());
        let sx = 0,
          sy = 0;
        const n = Math.round(p.r * 3.5);
        for (let i = 0; i < n; i++) {
          if (i % 14 === 0) {
            // New raft: elongated along the patch's axis.
            const a = g() * p.r,
              b = g() * p.r * 0.5;
            sx = cx + a * ca - b * sa;
            sy = cy + a * sa + b * ca;
          }
          const x = sx + g() * 9,
            y = sy + g() * 9,
            r = 0.8 + rnd() * 1.3;
          const path = paths[(rnd() * COLORS.length) | 0];
          path.moveTo(x + r, y);
          path.arc(x, y, r, 0, TAU);
        }
        for (let c = 0; c < COLORS.length; c++) {
          bc.fillStyle = `rgba(${COLORS[c]}, 0.6)`;
          // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- canvas fill
          bc.fill(paths[c]);
        }
      }
    }

    // Tapered blades fanning in from a root near a corner.
    function paintReeds(bc) {
      const COLORS = ["30, 42, 24", "42, 56, 30", "56, 70, 36"];
      bc.save();
      bc.shadowColor = "rgba(0, 0, 0, 0.6)";
      bc.shadowBlur = 6 * dprScale;
      bc.shadowOffsetX = 2 * dprScale;
      bc.shadowOffsetY = 3 * dprScale;
      for (const c of swamp.reeds) {
        const rnd = prng(c.seed);
        const bx = c.fx * w + c.dx,
          by = c.fy * h + c.dy;
        const dir = Math.atan2(h / 2 - by, w / 2 - bx);
        const paths = COLORS.map(() => new Path2D());
        for (let i = 0; i < 46; i++) {
          const spread = (rnd() - 0.5) * 2.4;
          const ang = dir + spread;
          const len =
            c.reach * (0.35 + rnd() * 0.65) * (1 - Math.abs(spread) * 0.3);
          const wid = 1.8 + rnd() * 2.4;
          const bend = (rnd() - 0.5) * 0.6;
          const x0 = bx + (rnd() - 0.5) * 24,
            y0 = by + (rnd() - 0.5) * 24;
          const tx = x0 + Math.cos(ang) * len,
            ty = y0 + Math.sin(ang) * len;
          const qx = x0 + Math.cos(ang + bend) * len * 0.55,
            qy = y0 + Math.sin(ang + bend) * len * 0.55;
          const nx = -Math.sin(ang) * wid,
            ny = Math.cos(ang) * wid;
          // Later blades are lighter: they lie on top, nearer the light.
          const path = paths[Math.min(2, ((i / 46) * 3) | 0)];
          path.moveTo(x0 + nx, y0 + ny);
          path.quadraticCurveTo(qx + nx * 0.5, qy + ny * 0.5, tx, ty);
          path.quadraticCurveTo(qx - nx * 0.5, qy - ny * 0.5, x0 - nx, y0 - ny);
          path.closePath();
        }
        for (let k = 0; k < COLORS.length; k++) {
          bc.fillStyle = `rgb(${COLORS[k]})`;
          // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- canvas fill
          bc.fill(paths[k]);
        }
      }
      bc.restore();
    }

    function onReeds(x, y) {
      for (const c of swamp.reeds) {
        const dx = c.fx * w + c.dx - x,
          dy = c.fy * h + c.dy - y;
        if (dx * dx + dy * dy < c.reach * c.reach * 0.5) return true;
      }
      return false;
    }

    function buildGlow(dpr) {
      const R = 14;
      const s = document.createElement("canvas");
      s.width = s.height = Math.ceil(R * 2 * dpr);
      const c = s.getContext("2d");
      const m = s.width / 2;
      const g = c.createRadialGradient(m, m, 0, m, m, m);
      g.addColorStop(0, "rgba(236, 248, 170, 1)");
      g.addColorStop(0.12, "rgba(210, 236, 120, 0.8)");
      g.addColorStop(0.4, "rgba(170, 210, 90, 0.18)");
      g.addColorStop(1, "rgba(150, 200, 80, 0)");
      c.fillStyle = g;
      c.fillRect(0, 0, s.width, s.height);
      glow = { canvas: s, span: R * 2 };
    }

    // Each firefly wanders a slow loop and glows now and then.
    function drawFlies(t) {
      const { canvas: s, span } = glow;
      for (const f of swamp.flies) {
        const on = Math.sin(t * f.blink + f.ph);
        if (on <= 0.6) continue;
        const k = (on - 0.6) / 0.4;
        ctx.globalAlpha = k * k * 0.7;
        const x = f.fx * w + Math.sin(t * f.sx + f.ph) * f.ax,
          y = f.fy * h + Math.cos(t * f.sy + f.ph * 1.3) * f.ay;
        ctx.drawImage(s, x - span / 2, y - span / 2, span, span);
      }
      ctx.globalAlpha = 1;
    }

    // Water lilies: a few clusters of pads (and the odd flower) near the
    // banks, clear of the centered UI. Each is a sprite pre-rendered per
    // resize and drawn above the ripples with a slow, slight drift.
    // Positions are fractions of the screen plus a pixel offset, so clusters
    // keep their place and shape across resizes.
    function makeLilies() {
      const rand = (a, b) => a + Math.random() * (b - a);
      const list = [];
      const clusters = 2 + ((Math.random() * 2) | 0);
      for (let c = 0; c < clusters; c++) {
        // Alternate between the side and the top/bottom bands.
        const edge = (v) => (v < 0.5 ? rand(0.02, 0.16) : rand(0.84, 0.98));
        const side = c % 2 === 0;
        const fx = side ? edge(Math.random()) : rand(0.1, 0.9);
        const fy = side ? rand(0.1, 0.9) : edge(Math.random());
        const pads = [];
        const n = 3 + ((Math.random() * 4) | 0);
        for (let tries = 0; pads.length < n && tries < 60; tries++) {
          const r = pads.length ? rand(14, 34) : rand(32, 46);
          const a = rand(0, TAU),
            d = pads.length ? rand(30, 120) : 0;
          const dx = Math.cos(a) * d,
            dy = Math.sin(a) * d;
          // Pads may touch but barely overlap.
          if (
            pads.some(
              (p) => Math.hypot(p.dx - dx, p.dy - dy) < (p.r + r) * 0.92,
            )
          )
            continue;
          pads.push({ fx, fy, dx, dy, r, flower: false, rot: rand(0, TAU) });
        }
        list.push(...pads);
        // Most clusters bloom: a flower resting on the edge of a pad.
        if (Math.random() < 0.75) {
          const p = pads[0]; // the largest
          const a = rand(0, TAU);
          list.push({
            fx,
            fy,
            dx: p.dx + Math.cos(a) * p.r * 0.45,
            dy: p.dy + Math.sin(a) * p.r * 0.45,
            r: rand(15, 21),
            flower: true,
            rot: rand(0, TAU),
          });
        }
      }
      // A few fallen leaves drifting on their own.
      for (let i = 0; i < 3; i++) {
        const [fx, fy] = edgePoint();
        list.push({
          fx,
          fy,
          dx: 0,
          dy: 0,
          r: rand(14, 20),
          flower: false,
          leaf: true,
          rot: rand(0, TAU),
        });
      }
      for (const l of list) l.phase = rand(0, TAU);
      return list;
    }

    function sprite(r, dpr, paint) {
      const span = Math.ceil((r + 8) * 2); // margin for the drop shadow
      const s = document.createElement("canvas");
      s.width = s.height = Math.ceil(span * dpr);
      const c = s.getContext("2d");
      c.setTransform(dpr, 0, 0, dpr, (span * dpr) / 2, (span * dpr) / 2);
      paint(c, dpr);
      return { canvas: s, span };
    }

    // Shadow offsets ignore the transform, so they are turned by -rot here
    // to land bottom right once the sprite is drawn rotated.
    function shadow(c, dpr, rot, blur, alpha) {
      const cs = Math.cos(-rot),
        sn = Math.sin(-rot);
      c.shadowColor = `rgba(0, 0, 0, ${alpha})`;
      c.shadowBlur = blur * dpr;
      c.shadowOffsetX = (1.5 * cs - 2.5 * sn) * dpr;
      c.shadowOffsetY = (1.5 * sn + 2.5 * cs) * dpr;
    }

    // Lighting is fixed to the top left (like the ripples), but sprites are
    // rotated when drawn; `rot` is undone here so the light stays put.
    function padSprite(l, dpr) {
      const r = l.r;
      return sprite(r, dpr, (c) => {
        const gap = 0.14 + Math.random() * 0.1; // half-width of the slit
        const notch = Math.random() * TAU;
        const k = 2 + ((Math.random() * 3) | 0),
          ph = Math.random() * TAU;
        const STEPS = 56;
        const edge = new Path2D();
        edge.moveTo(0, 0);
        for (let i = 0; i <= STEPS; i++) {
          const a = notch + gap + ((TAU - 2 * gap) * i) / STEPS;
          const rr = r * (1 + 0.03 * Math.sin(a * k + ph));
          edge.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        edge.closePath();

        const lx = Math.cos(-l.rot - 2.36) * r * 0.4,
          ly = Math.sin(-l.rot - 2.36) * r * 0.4;
        const g = c.createRadialGradient(lx, ly, 0, 0, 0, r * 1.1);
        g.addColorStop(0, "rgb(44, 70, 42)");
        g.addColorStop(1, "rgb(20, 38, 26)");
        c.save();
        shadow(c, dpr, l.rot, 6, 0.6);
        c.fillStyle = g;
        // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- canvas fill
        c.fill(edge);
        c.restore();

        c.save();
        c.clip(edge);
        // Veins from the center toward the rim.
        c.strokeStyle = "rgba(130, 160, 110, 0.16)";
        c.lineWidth = 0.7;
        c.beginPath();
        const V = 13;
        for (let v = 0; v < V; v++) {
          const a = notch + gap + ((TAU - 2 * gap) * (v + 0.5)) / V;
          c.moveTo(0, 0);
          c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        c.stroke();
        // Slightly curled, darker rim (half the stroke is clipped away).
        c.strokeStyle = "rgba(0, 0, 0, 0.28)";
        c.lineWidth = 3;
        c.stroke(edge);
        c.restore();
        c.strokeStyle = "rgba(160, 200, 140, 0.18)";
        c.lineWidth = 1;
        c.beginPath();
        c.arc(0, 0, r * 0.98, -l.rot - 3.4, -l.rot - 1.3);
        c.stroke();
      });
    }

    const LEAF_BROWNS = [
      "rgb(74, 54, 32)",
      "rgb(86, 62, 34)",
      "rgb(64, 50, 30)",
    ];

    // A pointed leaf with its stem and midrib.
    function leafSprite(l, dpr) {
      const r = l.r;
      return sprite(r, dpr, (c) => {
        c.save();
        shadow(c, dpr, l.rot, 4, 0.5);
        c.fillStyle = LEAF_BROWNS[(Math.random() * LEAF_BROWNS.length) | 0];
        c.beginPath();
        c.moveTo(-r, 0);
        c.quadraticCurveTo(0, -r * 0.62, r, 0);
        c.quadraticCurveTo(0, r * 0.62, -r, 0);
        c.fill();
        c.restore();
        c.strokeStyle = "rgba(30, 20, 10, 0.55)";
        c.lineWidth = 0.8;
        c.beginPath();
        c.moveTo(-r - 4, 0.6);
        c.lineTo(r * 0.85, 0);
        c.stroke();
      });
    }

    function flowerSprite(l, dpr) {
      const r = l.r;
      return sprite(r, dpr, (c) => {
        const g = c.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
        g.addColorStop(0, "rgb(236, 226, 230)");
        g.addColorStop(1, "rgb(176, 128, 152)");
        const layers = [
          [9, 1, 0.3, 0],
          [9, 0.78, 0.28, 0.5],
          [7, 0.55, 0.26, 0.25],
        ];
        for (let li = 0; li < layers.length; li++) {
          const [n, len, wid, off] = layers[li];
          c.save();
          if (li === 0) shadow(c, dpr, l.rot, 5, 0.5);
          c.fillStyle = g;
          c.strokeStyle = "rgba(90, 40, 70, 0.35)";
          c.lineWidth = 0.5;
          for (let i = 0; i < n; i++) {
            const a = ((i + off) / n) * TAU;
            const ca = Math.cos(a),
              sa = Math.sin(a);
            const L = r * len,
              W = r * wid;
            // A pointed petal along angle a.
            c.beginPath();
            c.moveTo(0, 0);
            c.quadraticCurveTo(
              ca * L * 0.5 - sa * W,
              sa * L * 0.5 + ca * W,
              ca * L,
              sa * L,
            );
            c.quadraticCurveTo(
              ca * L * 0.5 + sa * W,
              sa * L * 0.5 - ca * W,
              0,
              0,
            );
            c.fill();
            c.stroke();
          }
          c.restore();
        }
        c.fillStyle = "rgb(214, 172, 70)";
        c.beginPath();
        c.arc(0, 0, r * 0.17, 0, TAU);
        c.fill();
        c.fillStyle = "rgb(240, 206, 110)";
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * TAU;
          c.fillRect(
            Math.cos(a) * r * 0.2 - 0.6,
            Math.sin(a) * r * 0.2 - 0.6,
            1.2,
            1.2,
          );
        }
      });
    }

    function buildLilies(dpr) {
      if (!lilies) lilies = makeLilies();
      for (const l of lilies)
        l.sprite = l.flower
          ? flowerSprite(l, dpr)
          : l.leaf
            ? leafSprite(l, dpr)
            : padSprite(l, dpr);
    }

    function onPad(x, y) {
      for (const l of lilies) {
        if (l.flower) continue;
        const dx = l.fx * w + l.dx - x,
          dy = l.fy * h + l.dy - y;
        if (dx * dx + dy * dy < (l.r + 3) * (l.r + 3)) return true;
      }
      return false;
    }

    function drawLilies(t) {
      for (const l of lilies) {
        // A barely-there drift and turn, as if nudged by the rain.
        const x = l.fx * w + l.dx + Math.sin(t * 0.13 + l.phase) * 1.2,
          y = l.fy * h + l.dy + Math.cos(t * 0.11 + l.phase) * 1.2;
        const a = l.rot + Math.sin(t * 0.2 + l.phase) * 0.03;
        const cs = Math.cos(a) * dprScale,
          sn = Math.sin(a) * dprScale;
        ctx.setTransform(cs, sn, -sn, cs, x * dprScale, y * dprScale);
        const { canvas: s, span } = l.sprite;
        ctx.drawImage(s, -span / 2, -span / 2, span, span);
      }
      ctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);
    }

    function spawn() {
      for (let i = 0; i < POOL; i++) {
        if (age[i] < LIFE) continue;
        // Drops landing on a pad or in the reeds leave no ring.
        let tries = 0;
        do {
          rx[i] = Math.random() * w;
          ry[i] = Math.random() * h;
        } while ((onPad(rx[i], ry[i]) || onReeds(rx[i], ry[i])) && ++tries < 4);
        age[i] = 0;
        amp[i] = 0.5 + Math.random() * 0.5; // drop size variety
        return;
      }
    }

    function strokeRings(rgb, peak, dx) {
      for (let b = 0; b < BUCKETS; b++) {
        const list = buckets[b];
        if (!list.length) continue;
        ctx.strokeStyle = `rgba(${rgb}, ${((b + 0.5) / BUCKETS) * peak})`;
        ctx.beginPath();
        for (let k = 0; k < list.length; k += 3) {
          const x = list[k] + dx,
            y = list[k + 1] + dx,
            r = list[k + 2];
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.stroke();
      }
    }

    return {
      // Slow, soft motion: 30fps is indistinguishable here.
      fps: 30,

      resize(W, H, dpr) {
        w = W;
        h = H;
        if (!lilies) lilies = makeLilies();
        if (!swamp) swamp = makeSwamp();
        buildBed();
        buildLilies(dpr);
        buildGlow(dpr);
        // A sparse drizzle: under 1 drop/s on a laptop screen.
        rate = Math.max(0.5, Math.min(1.6, (w * h) / 1500000));
        if (!age.some((a) => a < LIFE))
          for (let i = 0; i < Math.round(rate * 3); i++) {
            spawn();
            age[i] = Math.random() * LIFE; // pre-warm: start mid-shower
          }
      },

      draw(t, dt) {
        spawnAcc += dt * rate;
        while (spawnAcc >= 1) {
          spawnAcc -= 1;
          spawn();
        }

        ctx.drawImage(bed, 0, 0, w, h);

        clearBuckets(buckets);
        for (let i = 0; i < POOL; i++) {
          const a = (age[i] += dt);
          if (a >= LIFE) continue;
          const fade = 1 - a / LIFE;
          for (let k = 0; k < RINGS; k++) {
            const ak = a - k * GAP;
            if (ak <= 0) break;
            const r = 1.5 + ak * SPEED;
            // Energy spreads over a growing circle and dies out with time;
            // trailing rings are weaker.
            const e = fade * fade * amp[i] * (1 - k * 0.3) * (40 / (40 + r));
            const b = Math.min(BUCKETS - 1, (e * 1.8 * BUCKETS) | 0);
            if (b < 0) continue;
            buckets[b].push(rx[i], ry[i], r);
          }
        }

        // Lit from the top left: a pale crest edge above a dark trough edge.
        ctx.lineWidth = 1.3;
        strokeRings("0, 0, 0", 0.6, OFF);
        strokeRings(theme.starRgb, 0.34, -OFF);

        drawLilies(t);
        drawFlies(t);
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
  // Beams: soft bands of light sweeping slowly and glowing where they cross.
  // Everything is blurry by design, so it renders at a quarter resolution.
  // ---------------------------------------------------------------------------
  function Beams() {
    const COUNT = 6;
    const PALETTE = ["122, 162, 255", "160, 120, 255", "90, 200, 255"];
    // Per beam: drift speeds/phases for center x, y and angle; width; color.
    const P = new Float32Array(COUNT * 8);
    for (let i = 0; i < COUNT; i++) {
      const o = i * 8;
      P[o] = 0.02 + Math.random() * 0.04; // x speed
      P[o + 1] = Math.random() * TAU;
      P[o + 2] = 0.02 + Math.random() * 0.04; // y speed
      P[o + 3] = Math.random() * TAU;
      P[o + 4] = 0.03 + Math.random() * 0.05; // angle speed
      P[o + 5] = Math.random() * TAU;
      P[o + 6] = (i / COUNT) * Math.PI + Math.random() * 0.3; // base angle
      P[o + 7] = 0.05 + Math.random() * 0.1; // width, fraction of min side
    }
    let w = 0,
      h = 0,
      diag = 0,
      grads = [],
      widths = [],
      vignette = null;

    function build() {
      const palette = PALETTE;
      const peak = 0.24;
      const m = Math.min(w, h);
      grads = [];
      widths = [];
      for (let i = 0; i < COUNT; i++) {
        const bw = m * P[i * 8 + 7];
        const c = palette[i % palette.length];
        // Gradient in the beam's local space (across its width); the canvas
        // transform moves it with the beam, so it's built once, not per frame.
        const g = ctx.createLinearGradient(0, -bw / 2, 0, bw / 2);
        g.addColorStop(0, `rgba(${c}, 0)`);
        g.addColorStop(0.3, `rgba(${c}, ${peak * 0.3})`);
        g.addColorStop(0.46, `rgba(${c}, ${peak * 0.85})`);
        g.addColorStop(0.5, `rgba(${c}, ${peak})`);
        g.addColorStop(0.54, `rgba(${c}, ${peak * 0.85})`);
        g.addColorStop(0.7, `rgba(${c}, ${peak * 0.3})`);
        g.addColorStop(1, `rgba(${c}, 0)`);
        grads.push(g);
        widths.push(bw);
      }
      // Darken toward the edges so beams fade out instead of hard-cutting.
      vignette = ctx.createRadialGradient(
        w / 2,
        h / 2,
        m * 0.2,
        w / 2,
        h / 2,
        diag / 2,
      );
      vignette.addColorStop(0, theme.bgClear);
      vignette.addColorStop(1, theme.bg);
    }

    return {
      scale: 0.25,

      resize(W, H) {
        w = W;
        h = H;
        diag = Math.hypot(w, h);
        build();
      },

      draw(t) {
        ctx.fillStyle = theme.bg;
        ctx.fillRect(0, 0, w, h);

        // Additive light.
        ctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < COUNT; i++) {
          const o = i * 8;
          const cx = w * (0.5 + 0.42 * Math.sin(t * P[o] + P[o + 1]));
          const cy = h * (0.5 + 0.42 * Math.sin(t * P[o + 2] + P[o + 3]));
          const a = P[o + 6] + 0.6 * Math.sin(t * P[o + 4] + P[o + 5]);
          const cos = Math.cos(a),
            sin = Math.sin(a);
          ctx.setTransform(
            cos * dprScale,
            sin * dprScale,
            -sin * dprScale,
            cos * dprScale,
            cx * dprScale,
            cy * dprScale,
          );
          ctx.fillStyle = grads[i];
          ctx.fillRect(-diag, -widths[i] / 2, diag * 2, widths[i]);
        }
        ctx.setTransform(dprScale, 0, 0, dprScale, 0, 0);
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = vignette;
        ctx.fillRect(0, 0, w, h);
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
  // Engine
  // ---------------------------------------------------------------------------
  const SCENES = {
    particles: Particles,
    ripples: Ripples,
    space: Space,
    beams: Beams,
    orbs: Orbs,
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
    if (raf || reduceMotion || document.hidden) return;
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

  document.addEventListener("visibilitychange", () => {
    document.hidden ? stop() : start();
  });

  readTheme();
  use(window.Starp ? Starp.settings.background : "particles");
  if (window.Starp)
    Starp.onSettings((s, prev) => {
      if (s.background !== prev.background) use(s.background);
    });
  start();
})();
