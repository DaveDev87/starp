// Favorites: add / edit / remove.
// Storage: localStorage gives a synchronous read so favorites render on the very
// first frame; chrome.storage.sync mirrors it so favorites follow the user across
// devices and stay in step across open tabs.
(() => {
  'use strict';

  const KEY = 'favorites';
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.runtime;

  const list = document.getElementById('favs');
  const addBtn = document.getElementById('add');
  const dlg = document.getElementById('dlg');
  const form = document.getElementById('form');
  const dlgTitle = document.getElementById('dlg-title');
  const fTitle = document.getElementById('f-title');
  const fUrl = document.getElementById('f-url');
  const fDelete = document.getElementById('f-delete');
  const fCancel = document.getElementById('f-cancel');

  const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  let favs = load();
  let editingId = null;

  function load() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  }

  function save() {
    const json = JSON.stringify(favs);
    try { localStorage.setItem(KEY, json); } catch {}
    if (hasChrome) chrome.storage.sync.set({ [KEY]: favs }).catch(() => {});
  }

  function normalizeUrl(raw) {
    let s = raw.trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
    try { return new URL(s).href; } catch { return null; }
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }

  function faviconUrl(pageUrl) {
    // Chrome's built-in favicon cache: local, no network request.
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', pageUrl);
    u.searchParams.set('size', '64');
    return u.href;
  }

  function render() {
    const frag = document.createDocumentFragment();
    for (const f of favs) {
      const li = document.createElement('li');
      li.className = 'fav';
      li.dataset.id = f.id;

      const a = document.createElement('a');
      a.href = f.url;
      a.title = f.url;

      const label = f.title || hostOf(f.url);
      if (hasChrome) {
        const img = document.createElement('img');
        img.src = faviconUrl(f.url);
        img.alt = '';
        img.width = 32; img.height = 32;
        img.decoding = 'async';
        a.append(img);
      } else {
        const letter = document.createElement('span');
        letter.className = 'letter';
        letter.textContent = label.charAt(0).toUpperCase();
        a.append(letter);
      }
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = label;
      a.append(name);

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'ctl edit';
      edit.dataset.action = 'edit';
      edit.title = 'Edit';
      edit.setAttribute('aria-label', `Edit ${label}`);
      edit.innerHTML = ICON_EDIT;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ctl del';
      del.dataset.action = 'delete';
      del.title = 'Remove';
      del.setAttribute('aria-label', `Remove ${label}`);
      del.innerHTML = ICON_DEL;

      li.append(a, edit, del);
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  function openDialog(fav) {
    editingId = fav ? fav.id : null;
    dlgTitle.textContent = fav ? 'Edit favorite' : 'Add favorite';
    fTitle.value = fav ? fav.title : '';
    fUrl.value = fav ? fav.url : '';
    fUrl.setCustomValidity('');
    fDelete.hidden = !fav;
    dlg.showModal();
    (fav ? fTitle : fUrl).focus();
  }

  function remove(id) {
    favs = favs.filter((f) => f.id !== id);
    save();
    render();
  }

  // ---- Events ----
  addBtn.addEventListener('click', () => openDialog(null));

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.closest('.fav').dataset.id;
    if (btn.dataset.action === 'edit') openDialog(favs.find((f) => f.id === id));
    else remove(id);
  });

  fUrl.addEventListener('input', () => fUrl.setCustomValidity(''));

  form.addEventListener('submit', (e) => {
    const url = normalizeUrl(fUrl.value);
    if (!url) {
      e.preventDefault();
      fUrl.setCustomValidity('Enter a valid URL');
      fUrl.reportValidity();
      return;
    }
    const title = fTitle.value.trim();
    if (editingId) {
      const f = favs.find((x) => x.id === editingId);
      if (f) { f.title = title; f.url = url; }
    } else {
      favs.push({ id: crypto.randomUUID(), title, url });
    }
    save();
    render();
  });

  fCancel.addEventListener('click', () => dlg.close());
  fDelete.addEventListener('click', () => {
    if (editingId) remove(editingId);
    dlg.close();
  });
  // Click on backdrop closes the dialog.
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  // ---- Sync ----
  if (hasChrome) {
    const apply = (v) => {
      if (!Array.isArray(v)) return;
      const json = JSON.stringify(v);
      if (json === JSON.stringify(favs)) return;
      favs = v;
      try { localStorage.setItem(KEY, json); } catch {}
      render();
    };
    chrome.storage.sync.get(KEY).then((r) => {
      if (Array.isArray(r[KEY])) apply(r[KEY]);
      else if (favs.length) chrome.storage.sync.set({ [KEY]: favs }).catch(() => {});
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes[KEY]) apply(changes[KEY].newValue);
    });
  }

  render();
})();
