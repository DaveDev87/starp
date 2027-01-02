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

  // ---------------------------------------------------------------------------
  // Palettes: the scenePalette setting. "original" keeps the colors each scene
  // was designed with; the others recolor every scene from one hue or a mix.
  // Values are "r, g, b" so scenes can add their own opacity.
  // ---------------------------------------------------------------------------
  const ORIGINAL = {
    star: "", // "" means --scene-star-rgb
    nebula: ["90, 110, 220", "140, 90, 210"],
    orbs: ["110, 140, 255", "170, 110, 255", "70, 190, 255", "255, 120, 200"],
    circuit: {
      mask: "14, 40, 38",
      halo: "60, 130, 130",
      trace: "100, 170, 175",
      pad: "110, 175, 180",
      pin: "120, 180, 185",
      chip: "120, 150, 170",
      spark: "130, 220, 255",
      core: "235, 250, 255",
    },
    dust: "150, 200, 255",
    ascii: ["200, 210, 235", "220, 228, 250"],
    blocks: [
      "57, 72, 46",
      "103, 133, 73",
      "158, 206, 106",
      "187, 221, 151",
      "218, 236, 198",
    ],
    desert: {
      sky: "196, 92, 48",
      sun: "255, 214, 160",
      sand: [
        "72, 40, 28",
        "134, 74, 44",
        "204, 122, 66",
        "236, 172, 108",
        "255, 222, 176",
      ],
      dust: "255, 206, 150",
    },
    metal: {
      ink: "9, 9, 14",
      paper: "244, 244, 248", // the light variant's clearing
      sheen: ["218, 218, 234", "112, 112, 134", "46, 46, 60"],
      rim: ["104, 66, 40", "246, 230, 208", "158, 194, 244", "46, 46, 92"],
      flare: ["206, 58, 44", "255, 206, 70"],
    },
  };

  // star: near-white tint. glow: four hues for soft light. shades: five steps
  // from dim to bright, which may shift hue.
  const tinted = (star, glow, shades) => ({
    star,
    nebula: [glow[0], glow[1]],
    orbs: glow,
    circuit: {
      // Covers the whole board, so darker than any shade.
      mask: shades[0]
        .split(", ")
        .map((c) => Math.round(c * 0.4))
        .join(", "),
      halo: shades[1],
      trace: shades[2],
      pad: shades[2],
      pin: shades[2],
      chip: shades[2],
      spark: shades[3],
      core: shades[4],
    },
    dust: shades[3],
    ascii: [shades[3], shades[4]],
    blocks: shades,
    desert: { sky: glow[0], sun: shades[4], sand: shades, dust: shades[3] },
    metal: {
      ink: shades[0]
        .split(", ")
        .map((c) => Math.round(c * 0.16))
        .join(", "),
      paper: shades[4]
        .split(", ")
        .map((c) => Math.round(255 - (255 - c) * 0.3))
        .join(", "),
      sheen: [shades[4], shades[2], shades[0]],
      rim: [shades[1], shades[4], glow[0], shades[0]],
      flare: [glow[1], glow[3]],
    },
  });

  // Swatches in newtab.html (.bg-thumb[data-palette]) mirror the glow colors.
  const PALETTES = {
    original: ORIGINAL,
    ocean: tinted(
      "205, 235, 255",
      ["40, 120, 255", "0, 190, 220", "60, 150, 255", "80, 230, 210"],
      [
        "26, 64, 84",
        "38, 112, 148",
        "64, 178, 220",
        "128, 210, 238",
        "204, 238, 250",
      ],
    ),
    forest: tinted(
      "220, 250, 225",
      ["40, 180, 110", "130, 200, 70", "30, 170, 150", "190, 220, 90"],
      [
        "40, 72, 50",
        "66, 128, 84",
        "104, 200, 130",
        "156, 224, 168",
        "212, 242, 216",
      ],
    ),
    violet: tinted(
      "232, 222, 255",
      ["130, 90, 255", "200, 90, 255", "95, 100, 255", "240, 120, 240"],
      [
        "58, 46, 88",
        "104, 80, 164",
        "164, 126, 245",
        "196, 170, 250",
        "228, 216, 255",
      ],
    ),
    rose: tinted(
      "255, 225, 234",
      ["255, 90, 150", "255, 130, 120", "210, 80, 190", "255, 170, 190"],
      [
        "84, 42, 62",
        "150, 68, 104",
        "240, 112, 160",
        "248, 164, 194",
        "255, 216, 228",
      ],
    ),
    ember: tinted(
      "255, 228, 210",
      ["255, 90, 50", "255, 150, 50", "220, 50, 70", "255, 190, 90"],
      [
        "88, 44, 28",
        "156, 74, 40",
        "244, 122, 62",
        "250, 170, 118",
        "255, 220, 194",
      ],
    ),
    gold: tinted(
      "255, 242, 210",
      ["240, 180, 50", "255, 140, 40", "210, 200, 80", "255, 215, 120"],
      [
        "80, 64, 30",
        "144, 114, 46",
        "226, 184, 76",
        "238, 208, 130",
        "250, 236, 196",
      ],
    ),
    mono: tinted(
      "240, 240, 240",
      ["150, 150, 160", "110, 110, 118", "190, 190, 198", "130, 130, 138"],
      [
        "56, 56, 58",
        "108, 108, 112",
        "170, 170, 174",
        "204, 204, 208",
        "236, 236, 238",
      ],
    ),
    aurora: tinted(
      "215, 255, 240",
      ["40, 220, 150", "130, 90, 255", "30, 180, 200", "190, 100, 240"],
      [
        "48, 48, 92",
        "40, 116, 128",
        "60, 206, 154",
        "140, 236, 190",
        "218, 252, 234",
      ],
    ),
    sunset: tinted(
      "255, 230, 220",
      ["255, 120, 60", "190, 70, 200", "255, 80, 120", "255, 190, 90"],
      [
        "70, 40, 92",
        "152, 58, 118",
        "244, 100, 104",
        "255, 168, 98",
        "255, 226, 176",
      ],
    ),
    neon: tinted(
      "225, 240, 255",
      ["255, 50, 180", "0, 210, 255", "150, 70, 255", "60, 255, 220"],
      [
        "58, 36, 96",
        "136, 48, 164",
        "240, 70, 190",
        "90, 220, 255",
        "206, 246, 255",
      ],
    ),
    crimson: tinted(
      "255, 220, 216",
      ["230, 30, 50", "160, 20, 60", "255, 80, 70", "200, 40, 90"],
      [
        "76, 28, 34",
        "140, 38, 48",
        "224, 58, 68",
        "244, 126, 126",
        "255, 208, 204",
      ],
    ),

    // After Studio Ghibli films. Each comment names its four glow colors.
    // Totoro: camphor tree, Catbus, rainy sky, straw.
    totoro: tinted(
      "236, 244, 214",
      ["96, 150, 70", "226, 150, 64", "110, 170, 190", "236, 208, 130"],
      [
        "44, 58, 40",
        "84, 112, 62",
        "150, 184, 92",
        "212, 204, 142",
        "244, 236, 208",
      ],
    ),
    // Spirited: bathhouse red, lanterns, flooded plain, Haku.
    spirited: tinted(
      "255, 238, 214",
      ["214, 62, 48", "244, 176, 66", "50, 130, 160", "120, 200, 190"],
      [
        "38, 40, 74",
        "150, 46, 50",
        "240, 158, 66",
        "250, 204, 120",
        "255, 238, 204",
      ],
    ),
    // Mononoke: deep forest, San's mask, spirit pool, kodama.
    mononoke: tinted(
      "228, 244, 232",
      ["38, 110, 84", "196, 44, 48", "70, 170, 180", "222, 226, 200"],
      [
        "32, 58, 50",
        "64, 104, 80",
        "222, 82, 72",
        "150, 206, 190",
        "238, 240, 224",
      ],
    ),
    // Howl: alpine sky, Calcifer, meadow, flowers.
    howl: tinted(
      "228, 240, 255",
      ["92, 160, 226", "244, 138, 70", "124, 190, 110", "240, 150, 180"],
      [
        "42, 60, 96",
        "74, 112, 160",
        "122, 184, 232",
        "246, 190, 150",
        "255, 240, 214",
      ],
    ),
    // Ponyo: Ponyo's red, sea, green bucket, ham-yellow.
    ponyo: tinted(
      "255, 234, 222",
      ["244, 96, 80", "36, 150, 200", "120, 214, 190", "255, 196, 90"],
      [
        "24, 66, 96",
        "34, 128, 160",
        "250, 116, 98",
        "255, 186, 150",
        "255, 238, 214",
      ],
    ),
    // Kiki: night flight, red bow, Koriko's sea, roofs.
    kiki: tinted(
      "238, 232, 255",
      ["74, 92, 180", "226, 52, 66", "90, 180, 214", "240, 170, 110"],
      [
        "44, 42, 78",
        "82, 78, 140",
        "146, 156, 230",
        "240, 150, 130",
        "255, 232, 214",
      ],
    ),
    // Porco Rosso: red seaplane, Adriatic, cream stucco, lagoon.
    porco: tinted(
      "255, 244, 224",
      ["214, 48, 50", "30, 130, 200", "238, 222, 186", "64, 196, 200"],
      [
        "24, 56, 92",
        "30, 104, 156",
        "56, 178, 206",
        "240, 120, 100",
        "252, 238, 208",
      ],
    ),
    // Heron: heron's plumage, fire, overgrown tower, old paper.
    heron: tinted(
      "232, 238, 248",
      ["110, 136, 170", "240, 110, 48", "84, 130, 96", "226, 206, 150"],
      [
        "44, 52, 68",
        "82, 100, 124",
        "150, 172, 200",
        "240, 156, 96",
        "246, 236, 216",
      ],
    ),
  };
  let paletteName = "original";
  let palette = ORIGINAL;

  // The backdrop and default star color come from the --scene-* CSS custom
  // properties. The backdrop is always dark, independent of the page theme
  // (which only styles the UI) and of the palette; a light scene paints its own.
  const theme = {};
  function readTheme() {
    paletteName = window.Starp?.settings.scenePalette ?? "original";
    palette = PALETTES[paletteName] ?? ORIGINAL;
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    theme.bg = v("--scene-bg", "#07080d");
    theme.starRgb = palette.star || v("--scene-star-rgb", "225, 232, 255");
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
  // Space (default): a still star field where a share of stars twinkle, plus
  // the odd shooting star. Static stars and nebula are pre-rendered once per
  // resize.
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
      const tints = palette.nebula;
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
    const PALETTE = palette.orbs;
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
      const peak = 0.5;
      sprites = PALETTE.map((c) => {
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
    const C = palette.circuit;
    const SPARK = C.spark;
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
      g.addColorStop(0, `rgba(${C.core}, 0.95)`);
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
      // Faint tint of solder mask.
      b.fillStyle = `rgba(${C.mask}, 0.35)`;
      b.fillRect(0, 0, w, h);
      b.lineJoin = b.lineCap = "round";

      b.beginPath();
      for (const t of traces) {
        const p = t.pts;
        b.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) b.lineTo(p[i], p[i + 1]);
      }
      b.strokeStyle = `rgba(${C.halo}, 0.16)`;
      b.lineWidth = 4;
      b.stroke();
      b.strokeStyle = `rgba(${C.trace}, 0.26)`;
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
      b.fillStyle = `rgba(${C.pad}, 0.32)`;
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
        b.fillStyle = `rgba(${C.pin}, 0.35)`;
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
        b.strokeStyle = `rgba(${C.chip}, 0.22)`;
        b.lineWidth = 1;
        b.stroke();
        // Pin-1 dimple.
        b.fillStyle = `rgba(${C.chip}, 0.18)`;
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
    const DUST = palette.dust;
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
  // ASCII grid for scenes that keep clear of the page content (Donuts). Each
  // frame, a scene puts characters into cells with a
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
    const [INK, INK_HI] = palette.ascii;
    const grid = AsciiGrid({
      fontPx: 15,
      line: 17,
      tones: [
        `rgba(${INK}, 0.13)`,
        `rgba(${INK}, 0.26)`,
        `rgba(${INK}, 0.42)`,
        `rgba(${INK_HI}, 0.62)`,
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
  // Blocks (after omarchy.org): a grid of square pixels in shades of one
  // color (green by default), dense toward the edges and clear in the middle, flickering on and off as
  // slow waves and per-cell twinkles cross a threshold.
  // ---------------------------------------------------------------------------
  function Blocks() {
    const PITCH = 20;
    const CELL = 10;
    // Dim to bright; the dim shades show most often.
    const SHADES = palette.blocks.map((c) => `rgb(${c})`);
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
  // Desert: wind-shaped dunes under a low sun, all of it made of dust. The
  // sky, sun and dunes are pre-rendered once per resize; grains are written
  // straight into pixels, and how densely they settle is what shades a dune.
  // Each frame only moves the loose sand: grains creeping over the dunes,
  // plumes torn off the crests and motes adrift in the air, all in gusts.
  // ---------------------------------------------------------------------------
  function Desert() {
    const { sky, sun, sand, dust } = palette.desert;
    // Far to near. y: height of the dune's foot (screen fraction), amp: dune
    // height (screen fraction), gap: distance between dunes (of the span),
    // grain: size in CSS px, haze: how far it fades into the sky.
    const LAYERS = [
      { y: 0.6, amp: 0.045, gap: 0.17, grain: 0.7, haze: 0.62 },
      { y: 0.67, amp: 0.085, gap: 0.3, grain: 0.8, haze: 0.4 },
      { y: 0.78, amp: 0.14, gap: 0.48, grain: 1, haze: 0.2 },
      { y: 0.98, amp: 0.2, gap: 0.8, grain: 1.25, haze: 0 },
    ];
    const NL = LAYERS.length;
    const SUN_X = 0.27,
      SUN_Y = 0.47;
    const MAX = 2600; // loose grains
    const BUCKETS = 6;
    const CREEP = 0,
      PLUME = 1,
      AIR = 2;
    const styles = Array.from(
      { length: BUCKETS },
      (_, b) => `rgba(${dust}, ${(((b + 1) / BUCKETS) * 0.85).toFixed(3)})`,
    );
    const buckets = makeBuckets(BUCKETS);
    const layer = document.createElement("canvas");
    const lctx = layer.getContext("2d", { alpha: false });
    const seed = Math.random() * 1000;
    let w = 0,
      h = 0,
      n = 0, // loose grains
      scale = 1, // backing-store pixels per CSS pixel
      ridges = [], // per layer: ridge y at each CSS px of x
      owners = [], // per layer: the dune under each CSS px of x
      bend = null, // depth ** 0.85, which widens the ripples
      fronts = []; // per layer: the highest ridge in front of it
    // Sine table: the sand takes several sines per grain.
    const SIN = new Float32Array(4096);
    for (let i = 0; i < 4096; i++) SIN[i] = Math.sin((i / 4096) * TAU);
    const sin = (v) => SIN[(v * (4096 / TAU)) & 4095];
    // Seeded RNG for the settled grains, so a resize (the bookmarks bar
    // showing up in a new tab, say) doesn't reshuffle them.
    let rs = 0;
    const rand = () => {
      rs ^= rs << 13;
      rs ^= rs >>> 17;
      rs ^= rs << 5;
      return (rs >>> 0) / 4294967296;
    };
    const reseed = (k) => {
      rs = (hash(seed + k) * 4294967295) | 1;
    };
    let kind, lay, gx, gd, gv, gage, glife, gsize, gphase;

    // Smooth gusts travelling with the wind, 0..1.
    const gust = (x, t) => {
      const a = Math.sin((x / w) * 5 - t * 0.55 + seed);
      const b = Math.sin((x / w) * 11 - t * 0.9 + seed * 2);
      return 0.5 + 0.32 * a + 0.18 * b;
    };

    // Dunes of a layer: a long windward slope up to a sharp crest, then a
    // short slip face. Seeded, so a resize keeps the same desert.
    function shape(l) {
      const { y, amp, gap } = LAYERS[l];
      const step = Math.max(w, h * 1.1) * gap;
      const dunes = [];
      for (let i = -1; (i - 1) * step < w; i++) {
        const k = seed + l * 97 + i * 7;
        dunes.push({
          x: (i + 0.25 + hash(k) * 0.5) * step,
          top: h * amp * (0.6 + hash(k + 1) * 0.55),
          windward: step * (0.95 + hash(k + 2) * 0.3),
          slip: step * (0.5 + hash(k + 3) * 0.2),
          bend: hash(k + 4) * TAU,
          next: null,
          footX: 0,
          footY: 0,
          y0: 0,
          line: null,
          fall: null,
        });
      }
      dunes.forEach((d, i) => {
        d.next = dunes[i + 1] ?? d;
        d.footX = d.x + d.slip;
        d.footY = h * y;
        // Per row below the peak: where the crest line is, snaking down, and
        // how much of the light is left.
        d.y0 = h * y - d.top;
        const rows = Math.max(1, Math.ceil(h - d.y0) + 1);
        d.line = new Float32Array(rows);
        d.fall = new Float32Array(rows);
        for (let k = 0; k < rows; k++) {
          const e = k / d.top;
          d.line[k] =
            d.x + d.top * e * (0.5 + 0.45 * Math.sin(e * 2.3 + d.bend));
          d.fall[k] = Math.exp(-e * 0.55);
        }
      });
      const ridge = new Float32Array(w + 1);
      const owner = Array.from({ length: w + 1 });
      for (let x = 0; x <= w; x++) {
        let best = -1;
        for (const d of dunes) {
          const u = x < d.x ? (d.x - x) / d.windward : (x - d.x) / d.slip;
          const v = u < 1 ? d.top * (1 - u) ** (x < d.x ? 1.55 : 1.7) : 0;
          if (v > best) {
            best = v;
            owner[x] = d;
          }
        }
        const roll = Math.sin((x / step) * 2.1 + seed + l) * h * 0.008;
        ridge[x] = h * y - best + roll;
        const d = owner[x];
        if (x > d.x) {
          d.footX = x;
          d.footY = ridge[x];
        }
      }
      return { ridge, owner };
    }

    // Light on a dune at (x, y), 0..1. The crest line splits the sunlit slope
    // from the slip face, a pocket of shadow that closes further down, where
    // the next dune's slope runs in under it.
    function light(d, l, x, y, depth) {
      const { grain } = LAYERS[l];
      let row = Math.max(0, y - d.y0) | 0;
      let line = d.line[row];
      if (x > line && x > d.footX - Math.max(0, y - d.footY) * 1.3) {
        d = d.next;
        row = Math.max(0, y - d.y0) | 0;
        line = d.line[row];
      }
      const lit = Math.min(
        1,
        Math.max(0, (line - x) / (1.5 + row * 0.12) + 0.5),
      );
      const k = d.fall[row];
      const near = 1 - 0.55 * Math.min(1, Math.abs(x - line) / d.windward);
      const face = lit * 0.85 * near + (1 - lit) * 0.05;
      // Wind ripples: wavy, wider toward the viewer, and only in patches.
      const wave = sin(x * 0.011 + l * 2 + depth * 0.02);
      const ripple =
        sin((bend[depth | 0] * 0.8) / grain + wave * 6 + x * 0.03) *
        (0.5 + 0.5 * sin(x * 0.007 - depth * 0.025 + seed));
      const rim = depth < 2 * grain ? 0.3 * lit : 0;
      return (face * k + 0.24 * (1 - k)) * (1 + 0.26 * ripple) + rim;
    }

    // "r, g, b" as a pixel with no alpha yet (little-endian ABGR).
    const pixel = (s) => {
      const [red, green, blue] = s.split(",").map(Number);
      return (blue << 16) | (green << 8) | red;
    };
    const tones = sand.map(pixel);
    const sunTone = pixel(sun);

    // Grains are far too many for paths, so they are written as pixels to one
    // sheet, which is then stamped onto the layer.
    let px = null,
      pw = 0,
      ph = 0;
    function put(x, y, s, tone, a) {
      const c = (tone | ((a * 255) << 24)) >>> 0;
      const x0 = (x * scale) | 0,
        y0 = (y * scale) | 0;
      const x1 = Math.min(pw, x0 + s),
        y1 = Math.min(ph, y0 + s);
      for (let j = y0; j < y1; j++)
        for (let o = j * pw + x0, end = j * pw + x1; o < end; o++) px[o] = c;
    }
    const grainPx = (grain) => Math.max(1, Math.round(grain * scale));

    function renderLayer(dpr) {
      scale = dpr;
      pw = layer.width = Math.round(w * dpr);
      ph = layer.height = Math.round(h * dpr);
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lctx.fillStyle = theme.bg;
      lctx.fillRect(0, 0, w, h);

      // Dusty air: a band over the horizon and a halo around the sun.
      const hy = h * LAYERS[0].y;
      const sx = w * SUN_X,
        sy = h * SUN_Y,
        sr = Math.min(w, h) * 0.13;
      let g = lctx.createLinearGradient(0, 0, 0, hy);
      g.addColorStop(0, `rgba(${sky}, 0)`);
      g.addColorStop(1, `rgba(${sky}, 0.3)`);
      lctx.fillStyle = g;
      lctx.fillRect(0, 0, w, h);
      g = lctx.createRadialGradient(sx, sy, sr * 0.5, sx, sy, sr * 5);
      g.addColorStop(0, `rgba(${sun}, 0.2)`);
      g.addColorStop(0.35, `rgba(${sky}, 0.14)`);
      g.addColorStop(1, `rgba(${sky}, 0)`);
      lctx.fillStyle = g;
      lctx.fillRect(0, 0, w, h);

      // Solid dunes under the grains, so near ones hide what is behind.
      for (let l = 0; l < NL; l++) {
        const { haze } = LAYERS[l];
        const r = ridges[l];
        lctx.beginPath();
        lctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 2) lctx.lineTo(x, r[x]);
        lctx.lineTo(w, r[w]);
        lctx.lineTo(w, h);
        lctx.fillStyle = theme.bg;
        lctx.fill();
        lctx.fillStyle = `rgba(${sand[0]}, ${0.3 + haze * 0.5})`;
        lctx.fill();
      }

      const horizon = fronts[NL];
      const image = lctx.createImageData(pw, ph);
      px = new Uint32Array(image.data.buffer);
      const fine = grainPx(0.7);
      reseed(1);
      // The sun: a disc of dust, thinning toward the horizon haze.
      const sunGrains = Math.min(26000, sr * sr * 1.6);
      for (let i = 0; i < sunGrains; i++) {
        const a = rand() * TAU;
        const r = sr * Math.sqrt(rand());
        const x = sx + Math.cos(a) * r,
          y = sy + Math.sin(a) * r;
        if (x < 0 || x >= w || y >= horizon[x | 0]) continue;
        const low = (y - sy + sr) / (2 * sr);
        if (rand() < low * 0.55) continue;
        put(x, y, fine, sunTone, 0.75 - 0.35 * low);
      }
      // Dust hanging in the sky, thicker near the horizon.
      for (let i = (w * h) / 900; i > 0; i--) {
        const x = rand() * w;
        const y = hy * Math.sqrt(rand());
        if (y < horizon[x | 0])
          put(x, y, fine, tones[3], 0.08 + 0.3 * rand() * (y / hy));
      }

      for (let l = 0; l < NL; l++) settle(l);

      const sheet = document.createElement("canvas");
      sheet.width = pw;
      sheet.height = ph;
      sheet.getContext("2d").putImageData(image, 0, 0);
      lctx.drawImage(sheet, 0, 0, w, h);
      px = null;
    }

    // Settles the grains of one dune layer, column by column.
    function settle(l) {
      const { grain, haze } = LAYERS[l];
      const r = ridges[l],
        own = owners[l],
        front = fronts[l];
      const s = grainPx(grain);
      const per = 1 / (3 * grain * grain);
      for (let c = 0; c < w; c++) {
        const room = front[c] - r[c];
        if (room <= 0) continue;
        reseed(l * 10007 + c + 2);
        for (let i = room * per - rand(); i > 0; i--) {
          const x = c + rand();
          const depth = rand() * room;
          const y = r[c] + depth;
          const v = light(own[c], l, x, y, depth) * (1 - haze * 0.35);
          if (rand() > v * 1.7 + 0.07) continue;
          const tone = Math.min(4, Math.max(1, (v * 4.2 + rand()) | 0));
          put(x, y, s, tones[tone], Math.min(0.95, 0.25 + v * 0.75));
        }
      }
    }

    // Sends a grain off again: from anywhere on a dune, or from near a crest.
    function spawn(i) {
      gage[i] = 0;
      gphase[i] = Math.random() * TAU;
      if (kind[i] === AIR) {
        gx[i] = Math.random() * w * 1.2 - w * 0.2;
        gd[i] = Math.random() * h;
        gv[i] = 14 + Math.random() * 40;
        glife[i] = 6 + Math.random() * 8;
        gsize[i] = 0.8 + Math.random() * 1.1;
        return;
      }
      const l = lay[i];
      const { grain } = LAYERS[l];
      let x = Math.random() * w;
      if (kind[i] === PLUME) {
        const d = owners[l][x | 0];
        x = d.x - Math.random() ** 2 * d.windward * 0.4;
        gd[i] = 0;
        gv[i] = (30 + Math.random() * 55) * grain;
        glife[i] = 1.2 + Math.random() * 2.2;
      } else {
        const c = x | 0;
        const room = Math.max(2, fronts[l][c] - ridges[l][c]);
        gd[i] = Math.random() ** 1.6 * room;
        gv[i] = (10 + Math.random() * 26) * grain;
        glife[i] = 2.5 + Math.random() * 4;
      }
      gx[i] = x;
      gsize[i] = grain * (0.9 + Math.random() * 0.5);
    }

    function scatter() {
      kind = new Uint8Array(MAX);
      lay = new Uint8Array(MAX);
      gx = new Float32Array(MAX);
      gd = new Float32Array(MAX); // depth on the dune; screen y for motes
      gv = new Float32Array(MAX);
      gage = new Float32Array(MAX);
      glife = new Float32Array(MAX);
      gsize = new Float32Array(MAX);
      gphase = new Float32Array(MAX);
      for (let i = 0; i < MAX; i++) {
        const r = Math.random();
        kind[i] = r < 0.4 ? CREEP : r < 0.88 ? PLUME : AIR;
        lay[i] = (Math.random() * NL) | 0;
        spawn(i);
        // Mid-flight from the first frame, also when it is the only one.
        gage[i] = Math.random() * glife[i];
        gx[i] += gv[i] * gage[i];
      }
    }

    return {
      fps: 60,

      resize(W, H, dpr) {
        if (W === w && H === h && dpr === scale) return;
        w = Math.max(1, Math.round(W));
        h = Math.max(1, Math.round(H));
        bend = new Float32Array(h + 2);
        for (let i = 0; i < h + 2; i++) bend[i] = i ** 0.85;
        const shapes = LAYERS.map((_, l) => shape(l));
        ridges = shapes.map((s) => s.ridge);
        owners = shapes.map((s) => s.owner);
        // fronts[l] covers layers after l; the extra last one covers them all.
        fronts = [];
        const cover = new Float32Array(w + 1).fill(h);
        for (let l = NL - 1; l >= 0; l--) {
          fronts[l] = cover.slice();
          for (let x = 0; x <= w; x++)
            cover[x] = Math.min(cover[x], ridges[l][x]);
        }
        fronts[NL] = cover;

        n = Math.min(MAX, Math.round((w * h) / 620));
        // Loose sand keeps flying through a resize.
        if (!kind) scatter();
        renderLayer(dpr);
      },

      draw(t, dt) {
        ctx.drawImage(layer, 0, 0, w, h);

        clearBuckets(buckets);
        for (let i = 0; i < n; i++) {
          const wind = gust(gx[i], t);
          gage[i] += dt;
          gx[i] += gv[i] * (0.5 + wind) * dt;
          if (gage[i] >= glife[i] || gx[i] >= w + 4) spawn(i);
          const x = gx[i];
          if (x < 0 || x >= w) continue;
          const k = gage[i] / glife[i];
          const c = x | 0;
          const l = lay[i];
          let y,
            a = Math.sin(k * Math.PI) * (0.25 + 0.75 * wind);
          if (kind[i] === AIR) {
            y = gd[i] + Math.sin(t * 0.7 + gphase[i]) * 7;
            a *= 0.45;
          } else {
            const { grain } = LAYERS[l];
            y = ridges[l][c] + gd[i];
            if (kind[i] === PLUME) {
              // Lifted off the crest, then trailing over the slip face.
              const spread = 0.35 + 0.65 * (gphase[i] / TAU);
              y -= (3 + 30 * k * spread) * grain * (0.4 + wind * 0.8);
              a = (1 - k) * Math.min(1, k * 8) * (0.15 + 0.85 * wind);
            } else a *= 0.75;
            if (y >= fronts[l][c]) continue; // behind a nearer dune
            a *= 1 - LAYERS[l].haze * 0.5;
          }
          if (a < 0.5 / BUCKETS) continue;
          const b = Math.min(BUCKETS - 1, (a * BUCKETS) | 0);
          buckets[b].push(x, y, gsize[i]);
        }
        for (let b = 0; b < BUCKETS; b++) {
          const list = buckets[b];
          if (!list.length) continue;
          ctx.fillStyle = styles[b];
          ctx.beginPath();
          for (let k = 0; k < list.length; k += 3) {
            const s = list[k + 2];
            // Stretched along the wind.
            ctx.rect(list[k] - s, list[k + 1] - s / 2, s * 2, s);
          }
          ctx.fill();
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Metal: liquid chrome (after adamperlis.com) pooled around the edges of the
  // screen, with a dark clearing for the tiles. A smooth field, folded by a
  // few slow sines, runs through a repeating color ramp: black, a thin rim
  // split into colors as if through a prism, then a bright sheen sinking back
  // to black. The field is only evaluated on a coarse grid and interpolated in
  // between, so a pixel costs one addition and one table lookup.
  // The light variant is the same metal on white: only the ramp differs.
  // ---------------------------------------------------------------------------
  // Each page starts somewhere else in the flow. Kept outside the scene, so a
  // new palette recolors the shapes on screen instead of replacing them.
  const metalStart = Math.random() * 1000;
  function Metal(light) {
    const GRID = 4; // canvas pixels between field samples
    const MAX_PIXELS = 300000;
    const RAMP = 2048; // a power of two: phases wrap with a bit mask
    const MASK = RAMP - 1;
    const REST = 0.4; // the ramp's flat stretch, which fills the clearing
    // How far out the metal starts and reaches full depth: 0 is the center of
    // the screen, 1 the middle of an edge.
    const INNER = 0.76;
    const OUTER = 1.12;

    // Position in the cycle and color. Mostly dark (or light, in the light
    // variant), since the add buttons and the gear are drawn straight on it.
    const { ink, paper, sheen, rim, flare } = palette.metal;
    const DARK_STOPS = [
      [0, ink],
      [0.17, sheen[2]], // a dull reflection in the dark part
      [0.36, ink],
      [0.45, ink],
      [0.482, rim[0]],
      [0.505, rim[1]],
      [0.527, rim[2]],
      [0.56, rim[3]],
      [0.574, flare[0]],
      [0.586, flare[1]],
      [0.604, sheen[0]],
      [0.62, sheen[0]],
      [0.7, sheen[1]],
      [0.84, sheen[2]],
      [1, ink],
    ];
    // The same colors met from the bright side.
    const LIGHT_STOPS = [
      [0, paper],
      [0.17, sheen[0]],
      [0.36, paper],
      [0.45, paper],
      [0.474, flare[1]],
      [0.488, flare[0]],
      [0.504, rim[3]],
      [0.532, rim[2]],
      [0.554, rim[1]],
      [0.576, rim[0]],
      [0.604, ink],
      [0.625, ink],
      [0.69, sheen[1]],
      [0.8, sheen[0]],
      [1, paper],
    ];
    const STOPS = (light ? LIGHT_STOPS : DARK_STOPS).map(([at, c]) => [
      at,
      c.split(", ").map(Number),
    ]);
    const ramp = new Uint32Array(RAMP); // opaque pixels, as ImageData bytes
    const bytes = new Uint8ClampedArray(ramp.buffer);
    for (let i = 0, k = 0; i < RAMP; i++) {
      const p = i / RAMP;
      while (p >= STOPS[k + 1][0]) k++;
      const [p0, a] = STOPS[k],
        [p1, b] = STOPS[k + 1];
      const f = (p - p0) / (p1 - p0);
      // Between linear, which shows creases, and smooth, which shows stripes.
      const e = f + (f * f * (3 - 2 * f) - f) * 0.4;
      for (let c = 0; c < 3; c++) bytes[i * 4 + c] = a[c] + (b[c] - a[c]) * e;
      bytes[i * 4 + 3] = 255;
    }

    let pw = 0,
      ph = 0, // canvas size in its own pixels
      cols = 0,
      rows = 0,
      field, // ramp position at each grid point
      depth, // how much metal there is at each grid point, 0 in the clearing
      gx,
      gy, // grid coordinates, centered, in units of the short side
      image,
      pixels;

    return {
      // Slow and soft: 30fps at reduced resolution, upscaled by the GPU.
      fps: 30,
      get scale() {
        return Math.min(
          0.5,
          Math.sqrt(MAX_PIXELS / (window.innerWidth * window.innerHeight)),
        );
      },

      resize(w, h) {
        pw = canvas.width;
        ph = canvas.height;
        cols = Math.ceil(pw / GRID) + 1;
        rows = Math.ceil(ph / GRID) + 1;
        field = new Float32Array(cols * rows);
        gx = new Float32Array(cols);
        gy = new Float32Array(rows);
        const unit = Math.min(w, h) * dprScale;
        for (let i = 0; i < cols; i++) gx[i] = (i * GRID - pw / 2) / unit;
        for (let j = 0; j < rows; j++) gy[j] = (j * GRID - ph / 2) / unit;
        depth = new Float32Array(cols * rows);
        for (let j = 0, o = 0; j < rows; j++) {
          const y = (gy[j] * unit * 2) / ph;
          for (let i = 0; i < cols; i++, o++) {
            const x = (gx[i] * unit * 2) / pw;
            // A rounded rectangle, so the metal follows the screen's shape.
            const r = Math.sqrt(Math.sqrt(x * x * x * x + y * y * y * y));
            const f = Math.min(1, Math.max(0, (r - INNER) / (OUTER - INNER)));
            depth[o] = f * f * (3 - 2 * f);
          }
        }
        image = ctx.createImageData(pw, ph);
        pixels = new Uint32Array(image.data.buffer);
      },

      draw(t) {
        const s = metalStart + t;
        for (let j = 0, o = 0; j < rows; j++) {
          const y = gy[j];
          const bend = 0.3 * Math.sin(y * 2.6 + s * 0.13);
          for (let i = 0; i < cols; i++, o++) {
            if (!depth[o]) {
              field[o] = RAMP * REST;
              continue;
            }
            // Bend the plane, then lay waves on the bent coordinates: that is
            // what makes the bands pinch, fold and close into islands.
            const x = gx[i];
            const u = x + bend + 0.1 * Math.sin(y * 4.3 - x * 1.7 + s * 0.19);
            const v = y + 0.22 * Math.sin(u * 2.9 - s * 0.11);
            // Rising from the clearing's flat color, the field crosses the rim's
            // colors on its way out, so the metal ends in its own bright edge
            // instead of a fade.
            field[o] =
              RAMP *
              (REST +
                depth[o] *
                  (0.55 +
                    0.36 * Math.sin(u * 2.9 + v * 1.2 + s * 0.17) +
                    0.28 * Math.sin(v * 3.8 - u * 1.9 - s * 0.14)));
          }
        }

        for (let y = 0, p = 0; y < ph; y++) {
          const j = (y / GRID) | 0;
          const fy = y / GRID - j;
          let o = j * cols;
          let left = field[o] + (field[o + cols] - field[o]) * fy;
          for (let x = 0; x < pw; o++) {
            const right =
              field[o + 1] + (field[o + cols + 1] - field[o + 1]) * fy;
            const step = (right - left) / GRID;
            const end = Math.min(x + GRID, pw);
            for (let f = left; x < end; x++, f += step)
              pixels[p++] = ramp[f & MASK];
            left = right;
          }
        }
        ctx.putImageData(image, 0, 0);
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
    space: Space,
    orbs: Orbs,
    circuit: Circuit,
    waves: Waves,
    blocks: Blocks,
    donuts: Donuts,
    desert: Desert,
    metal: () => Metal(false),
    "metal-light": () => Metal(true),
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
    if (!SCENES[name]) name = "space";
    if (name === sceneName) return;
    sceneName = name;
    scene = SCENES[name]();
    clock = reduceMotion ? 10 : 0; // a still frame from mid-animation
    size();
    render(0);
  }

  // Scenes read the palette when they are built, so a new one means a rebuild.
  // The clock carries on, so slow motion doesn't jump back to its start.
  function recolor() {
    readTheme();
    scene = SCENES[sceneName]();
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
  // "image" setting syncs; a device without its own image shows Space.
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
      use("space");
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
  wanted = window.Starp ? Starp.background : "space";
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
    Starp.onSettings((s) => {
      if (s.scenePalette !== paletteName) recolor();
      if (Starp.background !== wanted) choose(Starp.background);
    });
  start();
})();
