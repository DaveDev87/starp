// Loaded synchronously in <head>: applies settings to <html> before first paint
// (no theme flash) and exposes a small storage helper shared by the other scripts.
//
// Storage strategy: localStorage for synchronous reads on page load, mirrored to
// chrome.storage.sync so data follows the user across devices and open tabs.
window.Starp = (() => {
  "use strict";

  const hasChrome =
    typeof chrome !== "undefined" &&
    !!(chrome.storage && chrome.runtime && chrome.runtime.id);

  function read(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v ?? fallback;
    } catch {
      return fallback;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
    if (hasChrome) chrome.storage.sync.set({ [key]: value }).catch(() => {});
  }

  // Reconcile a key with chrome.storage.sync and follow remote changes.
  function sync(key, getLocal, onRemote) {
    if (!hasChrome) return;
    const applyRemote = (v) => {
      if (v === undefined || JSON.stringify(v) === JSON.stringify(getLocal()))
        return;
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {}
      onRemote(v);
    };
    chrome.storage.sync
      .get(key)
      .then((r) => {
        if (r[key] !== undefined) applyRemote(r[key]);
        else chrome.storage.sync.set({ [key]: getLocal() }).catch(() => {});
      })
      .catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "sync" && changes[key]) applyRemote(changes[key].newValue);
    });
  }

  // ---- Settings ----
  const SIZES = ["small", "medium", "big", "xl"];
  const STYLES = ["icon", "label"];
  // Section visibility, as strings so they map straight onto data-* attributes.
  const TOGGLE = ["on", "off"];
  const OPTIONS = {
    theme: ["dark", "light", "mist", "palette", "auto"],
    background: [
      "space",
      "orbs",
      "circuit",
      "waves",
      "blocks",
      "donuts",
      "desert",
      "metal",
      "metal-light",
      "image",
    ],
    // Colors of the drawn backgrounds (PALETTES in backgrounds.js). "original"
    // keeps each scene's own.
    scenePalette: [
      "original",
      "ocean",
      "forest",
      "violet",
      "rose",
      "ember",
      "gold",
      "mono",
      "aurora",
      "sunset",
      "neon",
      "crimson",
      // Studio Ghibli films.
      "totoro",
      "spirited",
      "mononoke",
      "howl",
      "ponyo",
      "kiki",
      "porco",
      "heron",
    ],
    // Pixels, percent and pixels, as strings like every other option. The
    // sliders in newtab.html must use the same steps.
    radius: Array.from({ length: 17 }, (_, i) => String(i * 2)),
    transparency: Array.from({ length: 21 }, (_, i) => String(i * 5)),
    blur: Array.from({ length: 13 }, (_, i) => String(i * 2)),
    addStyle: ["ghost", "accent", "rail"],
    panelDock: ["right", "bottom", "center"],
    favSize: SIZES,
    favStyle: STYLES,
    tileSize: SIZES,
    tileStyle: STYLES,
    tileGrid: ["2", "3"],
    searchEngine: ["google", "youtube", "wallhaven"],
    showSearch: TOGGLE,
    showTiles: TOGGLE,
    showFavs: TOGGLE,
    bgShuffle: TOGGLE,
  };
  const DEFAULTS = {
    theme: "dark",
    background: "space",
    scenePalette: "original",
    radius: "0",
    transparency: "0",
    blur: "0",
    addStyle: "ghost",
    panelDock: "right",
    favSize: "medium",
    favStyle: "label",
    tileSize: "medium",
    tileStyle: "icon",
    tileGrid: "2",
    searchEngine: "google",
    showSearch: "on",
    showTiles: "on",
    showFavs: "on",
    bgShuffle: "off",
  };

  function clean(raw) {
    const out = { ...DEFAULTS };
    if (raw && typeof raw === "object") {
      // v1.1–1.2 had a single size/style for everything: carry it over to favorites.
      if (raw.favSize === undefined && raw.size !== undefined)
        raw = { ...raw, favSize: raw.size };
      if (raw.favStyle === undefined && raw.style !== undefined)
        raw = { ...raw, favStyle: raw.style };
      // Corners used to be a brutalist / rounded choice; rounded was 18px.
      if (raw.radius === undefined && raw.shape === "rounded")
        raw = { ...raw, radius: "18" };
      for (const k in OPTIONS) if (OPTIONS[k].includes(raw[k])) out[k] = raw[k];
    }
    return out;
  }

  let settings = clean(read("settings", null));
  const listeners = new Set();
  const root = document.documentElement;

  // The background this page shows. With bgShuffle on, each new tab picks a
  // random scene (never the custom image, and not the one the last tab got);
  // the saved setting is left alone, so turning shuffle off goes back to it.
  // Light scenes only come up with a light theme, so a dark setup never opens
  // on a white page.
  const SHUFFLE = OPTIONS.background.filter((b) => b !== "image");
  const LIGHT_SCENES = new Set(["metal-light"]);
  const lightTheme = () =>
    settings.theme === "light" ||
    settings.theme === "mist" ||
    (settings.theme === "auto" &&
      matchMedia("(prefers-color-scheme: light)").matches);
  function pickBackground() {
    if (settings.bgShuffle !== "on") return settings.background;
    const last = read("bgLast", "");
    const light = lightTheme();
    const pool = SHUFFLE.filter(
      (b) => b !== last && (light || !LIGHT_SCENES.has(b)),
    );
    const pick = pool[Math.floor(Math.random() * pool.length)];
    try {
      localStorage.setItem("bgLast", JSON.stringify(pick));
    } catch {}
    return pick;
  }
  let background = pickBackground();

  // Also called by panel.js to preview the sliders while they are dragged.
  function applySurfaces({ radius, transparency, blur }) {
    root.style.setProperty("--radius", radius);
    root.toggleAttribute("data-rounded", radius !== "0");
    root.style.setProperty("--transparency", transparency);
    root.style.setProperty("--blur", `${blur}px`);
    // Even an invisible backdrop-filter is redrawn with every frame of the
    // background, so it is only switched on when it shows.
    root.toggleAttribute("data-blur", blur !== "0" && transparency !== "0");
  }

  function apply() {
    root.dataset.theme = settings.theme;
    // What the "palette" theme takes its colors from: the scene palette, or
    // with "original" the scene on screen.
    root.dataset.tint =
      settings.scenePalette === "original" ? background : settings.scenePalette;
    // Flips the colors of whatever is drawn straight on the scene.
    root.toggleAttribute("data-scene-light", LIGHT_SCENES.has(background));
    applySurfaces(settings);
    root.dataset.addStyle = settings.addStyle;
    root.dataset.panelDock = settings.panelDock;
    root.dataset.favSize = settings.favSize;
    root.dataset.tileSize = settings.tileSize;
    root.dataset.tileStyle = settings.tileStyle;
    root.dataset.tileGrid = settings.tileGrid;
    root.dataset.showSearch = settings.showSearch;
    root.dataset.showTiles = settings.showTiles;
    root.dataset.showFavs = settings.showFavs;
  }

  function emit(prev) {
    // Choosing a background (here or on another device) shows it; turning
    // shuffle on keeps the current one until the next tab.
    if (
      settings.background !== prev.background ||
      (settings.bgShuffle === "off" && prev.bgShuffle === "on")
    )
      background = settings.background;
    apply();
    for (const fn of listeners) fn(settings, prev);
  }

  apply();

  sync(
    "settings",
    () => settings,
    (v) => {
      const prev = settings;
      settings = clean(v);
      emit(prev);
    },
  );

  return {
    hasChrome,
    read,
    write,
    sync,
    applySurfaces,
    get settings() {
      return settings;
    },
    // The scene shown on this page, which differs from settings.background
    // while shuffling.
    get background() {
      return background;
    },
    setSetting(key, value) {
      if (!OPTIONS[key] || !OPTIONS[key].includes(value)) return;
      // Re-choosing the saved background brings it back over a shuffled one.
      if (key === "background" && value !== background) {
        background = value;
        if (settings.background === value) return emit(settings);
      }
      if (settings[key] === value) return;
      const prev = settings;
      settings = { ...settings, [key]: value };
      write("settings", settings);
      emit(prev);
    },
    onSettings(fn) {
      listeners.add(fn);
    },
  };
})();
