// Loaded synchronously in <head>: applies settings to <html> before first paint
// (no theme flash) and exposes a small storage helper shared by the other scripts.
//
// Storage strategy: localStorage for synchronous reads on page load, mirrored to
// chrome.storage.sync so data follows the user across devices and open tabs.
window.Starp = (() => {
  'use strict';

  const hasChrome = typeof chrome !== 'undefined' && !!(chrome.storage && chrome.runtime && chrome.runtime.id);

  function read(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v ?? fallback;
    } catch { return fallback; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    if (hasChrome) chrome.storage.sync.set({ [key]: value }).catch(() => {});
  }

  // Reconcile a key with chrome.storage.sync and follow remote changes.
  function sync(key, getLocal, onRemote) {
    if (!hasChrome) return;
    const applyRemote = (v) => {
      if (v === undefined || JSON.stringify(v) === JSON.stringify(getLocal())) return;
      try { localStorage.setItem(key, JSON.stringify(v)); } catch {}
      onRemote(v);
    };
    chrome.storage.sync.get(key).then((r) => {
      if (r[key] !== undefined) applyRemote(r[key]);
      else chrome.storage.sync.set({ [key]: getLocal() }).catch(() => {});
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes[key]) applyRemote(changes[key].newValue);
    });
  }

  // ---- Settings ----
  const OPTIONS = {
    theme: ['dark', 'light', 'auto'],
    size: ['small', 'medium', 'big', 'xl'],
    style: ['icon', 'label', 'preview'],
  };
  const DEFAULTS = { theme: 'dark', size: 'medium', style: 'label' };

  function clean(raw) {
    const out = { ...DEFAULTS };
    if (raw && typeof raw === 'object') {
      for (const k in OPTIONS) if (OPTIONS[k].includes(raw[k])) out[k] = raw[k];
    }
    return out;
  }

  let settings = clean(read('settings', null));
  const listeners = new Set();
  const root = document.documentElement;

  function apply() {
    root.dataset.theme = settings.theme;
    root.dataset.size = settings.size;
    root.dataset.style = settings.style;
  }

  function emit(prev) {
    apply();
    for (const fn of listeners) fn(settings, prev);
  }

  apply();

  sync('settings', () => settings, (v) => {
    const prev = settings;
    settings = clean(v);
    emit(prev);
  });

  return {
    hasChrome,
    read,
    write,
    sync,
    get settings() { return settings; },
    setSetting(key, value) {
      if (!OPTIONS[key] || !OPTIONS[key].includes(value) || settings[key] === value) return;
      const prev = settings;
      settings = { ...settings, [key]: value };
      write('settings', settings);
      emit(prev);
    },
    onSettings(fn) { listeners.add(fn); },
  };
})();
