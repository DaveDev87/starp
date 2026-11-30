// Search bar above the tiles. Enter searches in this tab, ⌘/Ctrl+Enter in a
// new one; ⌘/Ctrl+G and ⌘/Ctrl+Y switch to Google and YouTube from anywhere on
// the page, "/" focuses the field and Esc leaves it. The chosen engine is the
// synced `searchEngine` setting.
(() => {
  "use strict";

  const ENGINES = {
    google: {
      name: "Google",
      url: "https://www.google.com/search?q=",
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.84 14.09A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.43.34-2.09V7.07H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.07l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z"/></svg>',
    },
    youtube: {
      name: "YouTube",
      url: "https://www.youtube.com/results?search_query=",
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#FF0000" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8z"/><path fill="#fff" d="M9.6 15.6 15.8 12 9.6 8.4z"/></svg>',
    },
    wallhaven: {
      name: "Wallhaven",
      url: "https://wallhaven.cc/search?q=",
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="9.5" r="1.6"/><path d="m21 16-5-5-9 9"/></svg>',
    },
  };
  const KEYS = { g: "google", y: "youtube" };
  const ORDER = Object.keys(ENGINES);

  const form = document.getElementById("search");
  const input = document.getElementById("search-q");
  const engineBtn = document.getElementById("search-engine");

  let shown = null;
  function render() {
    const id = Starp.settings.searchEngine;
    if (id === shown) return;
    shown = id;
    const e = ENGINES[id];
    engineBtn.innerHTML = e.icon;
    engineBtn.setAttribute("aria-label", "Search engine: " + e.name);
    input.placeholder = "Search " + e.name;
    input.setAttribute("aria-label", "Search " + e.name);
  }

  function use(id) {
    Starp.setSetting("searchEngine", id);
    input.focus();
  }

  function go(newTab) {
    const q = input.value.trim();
    if (!q) return;
    const url =
      ENGINES[Starp.settings.searchEngine].url + encodeURIComponent(q);
    if (newTab) {
      window.open(url, "_blank", "noopener");
      input.select();
    } else {
      location.assign(url);
    }
  }

  // Submitting (Enter, or the keyboard's search key) searches in this tab.
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    go(false);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      go(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.value = "";
      input.blur();
    }
  });

  engineBtn.addEventListener("click", () => {
    const i = ORDER.indexOf(Starp.settings.searchEngine);
    use(ORDER[(i + 1) % ORDER.length]);
  });

  // Page-wide, so the shortcuts also jump to the field. Skipped while a dialog
  // is open so they don't steal focus from it.
  document.addEventListener("keydown", (e) => {
    if (
      e.isComposing ||
      Starp.settings.showSearch === "off" ||
      document.querySelector("dialog[open]")
    )
      return;
    // "/" focuses the field, unless it's being typed into some other field.
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.target.closest("input, textarea, select, [contenteditable]"))
        return;
      e.preventDefault();
      input.focus();
      input.select();
      return;
    }
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const id = KEYS[e.key.toLowerCase()];
    if (!id) return;
    e.preventDefault();
    use(id);
  });

  Starp.onSettings(render);
  render();
})();
