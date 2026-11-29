// Favorites: add / edit / remove, rendered in the current shortcut style.
(() => {
  'use strict';

  const { hasChrome } = Starp;
  const KEY = 'favorites';
  const THUMB = (id) => 'thumb:' + id;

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

  let favs = Starp.read(KEY, []);
  if (!Array.isArray(favs)) favs = [];
  let thumbs = {}; // id -> data URL (preview style only)
  let editingId = null;

  function save() { Starp.write(KEY, favs); }

  function normalizeUrl(raw) {
    let s = raw.trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
    try { return new URL(s).href; } catch { return null; }
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }

  function faviconUrl(pageUrl, size) {
    // Chrome's built-in favicon cache: local, no network request.
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', pageUrl);
    u.searchParams.set('size', String(size));
    return u.href;
  }

  function iconEl(f, label, cls, size) {
    if (hasChrome) {
      const img = document.createElement('img');
      img.className = cls;
      img.src = faviconUrl(f.url, size);
      img.alt = '';
      img.decoding = 'async';
      return img;
    }
    const letter = document.createElement('span');
    letter.className = cls + ' letter';
    letter.textContent = label.charAt(0).toUpperCase();
    return letter;
  }

  function ctlButton(action, title, label, svg) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctl ' + action;
    b.dataset.action = action;
    b.title = title;
    b.setAttribute('aria-label', `${title} ${label}`);
    b.innerHTML = svg;
    return b;
  }

  function render() {
    const preview = Starp.settings.style === 'preview';
    const frag = document.createDocumentFragment();
    for (const f of favs) {
      const label = f.title || hostOf(f.url);
      const li = document.createElement('li');
      li.className = 'fav';
      li.dataset.id = f.id;

      const a = document.createElement('a');
      a.href = f.url;
      a.title = `${label}\n${f.url}`;
      a.setAttribute('aria-label', label);

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = label;

      if (preview) {
        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        if (thumbs[f.id]) {
          const shot = document.createElement('img');
          shot.className = 'shot';
          shot.src = thumbs[f.id];
          shot.alt = '';
          shot.decoding = 'async';
          thumb.append(shot);
        } else {
          thumb.append(iconEl(f, label, 'bigfav', 64));
        }
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.append(iconEl(f, label, 'smallfav', 32), name);
        a.append(thumb, meta);
      } else {
        a.append(iconEl(f, label, 'ico', 64), name);
      }

      li.append(a, ctlButton('edit', 'Edit', label, ICON_EDIT), ctlButton('delete', 'Remove', label, ICON_DEL));
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  // ---- Preview thumbnails (captured by background.js into chrome.storage.local) ----
  function loadThumbs() {
    if (!hasChrome || Starp.settings.style !== 'preview' || !favs.length) return;
    chrome.storage.local.get(favs.map((f) => THUMB(f.id))).then((r) => {
      let changed = false;
      for (const f of favs) {
        const src = r[THUMB(f.id)]?.src;
        if (src && thumbs[f.id] !== src) { thumbs[f.id] = src; changed = true; }
      }
      if (changed) render();
    }).catch(() => {});
  }

  function dropThumb(id) {
    delete thumbs[id];
    if (hasChrome) chrome.storage.local.remove(THUMB(id)).catch(() => {});
  }

  // ---- Dialog ----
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
    dropThumb(id);
    save();
    render();
  }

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
      if (f) {
        if (f.url !== url) dropThumb(f.id);
        f.title = title;
        f.url = url;
      }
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
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  // ---- Sync & settings ----
  Starp.sync(KEY, () => favs, (v) => {
    if (!Array.isArray(v)) return;
    favs = v;
    render();
    loadThumbs();
  });

  Starp.onSettings((s, prev) => {
    if (s.style !== prev.style) { render(); loadThumbs(); }
  });

  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || Starp.settings.style !== 'preview') return;
      let changed = false;
      for (const k in changes) {
        if (!k.startsWith('thumb:')) continue;
        const id = k.slice(6);
        const src = changes[k].newValue?.src;
        if (src) thumbs[id] = src; else delete thumbs[id];
        changed = true;
      }
      if (changed) render();
    });
  }

  render();
  loadThumbs();
})();
