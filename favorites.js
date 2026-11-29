// Favorites & folders.
//
// Data model (top level array, one level of nesting):
//   shortcut: { id, title, url }
//   folder:   { id, type: 'folder', title, items: shortcut[] }
//
// Folder tiles show a 2x2 grid of mini icons that open their site directly;
// clicking the tile itself (or "+N") opens the folder view. Drag & drop:
// drop on the middle of a shortcut → make a folder, on a folder → add to it,
// on a tile's edge → reorder.
(() => {
  'use strict';

  const { hasChrome } = Starp;
  const KEY = 'favorites';
  const MAX_MINI = 4;
  const THUMB = (id) => 'thumb:' + id;

  const $ = (id) => document.getElementById(id);
  const rootList = $('favs');
  const bar = $('bar');
  const addBtn = $('add');
  // Shortcut dialog
  const dlg = $('dlg');
  const form = $('form');
  const dlgTitle = $('dlg-title');
  const fTitle = $('f-title');
  const fUrl = $('f-url');
  const fFolder = $('f-folder');
  const fNewWrap = $('f-newfolder-wrap');
  const fNew = $('f-newfolder');
  const fDelete = $('f-delete');
  const fCancel = $('f-cancel');
  // Folder view
  const fdlg = $('fdlg');
  const fdTitle = $('fd-title');
  const fdList = $('fd-items');
  const fdAdd = $('fd-add');
  const fdClose = $('fd-close');
  const fdOut = $('fd-out');
  const fdUngroup = $('fd-ungroup');
  const fdDelete = $('fd-delete');

  const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const ICON_FOLDER = '<svg class="smallfav" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';

  let favs = sanitize(Starp.read(KEY, []));
  let thumbs = {};          // shortcut id -> data URL (preview style)
  let editingId = null;     // shortcut being edited in the dialog
  let openFolderId = null;  // folder shown in the folder view
  let drag = null;          // { id, isFolder, drop }

  // ---------- Model ----------
  function isShortcut(x) {
    return !!x && typeof x.id === 'string' && typeof x.url === 'string' && x.type !== 'folder';
  }

  function sanitize(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const x of v) {
      if (x && x.type === 'folder' && typeof x.id === 'string') {
        const items = Array.isArray(x.items) ? x.items.filter(isShortcut) : [];
        if (items.length) out.push({ id: x.id, type: 'folder', title: String(x.title || 'Folder'), items });
      } else if (isShortcut(x)) {
        out.push(x);
      }
    }
    return out;
  }

  // Find an item anywhere: { item, arr, index, folder }
  function locate(id) {
    for (let i = 0; i < favs.length; i++) {
      const x = favs[i];
      if (x.id === id) return { item: x, arr: favs, index: i, folder: null };
      if (x.type === 'folder') {
        const j = x.items.findIndex((y) => y.id === id);
        if (j >= 0) return { item: x.items[j], arr: x.items, index: j, folder: x };
      }
    }
    return null;
  }

  function detach(id) {
    const l = locate(id);
    if (!l) return null;
    l.arr.splice(l.index, 1);
    return l.item;
  }

  const folders = () => favs.filter((x) => x.type === 'folder');
  const allShortcuts = () => favs.flatMap((x) => (x.type === 'folder' ? x.items : [x]));
  const uuid = () => crypto.randomUUID();

  // Persist + re-render. Empty folders disappear.
  function commit() {
    favs = favs.filter((x) => x.type !== 'folder' || x.items.length > 0);
    Starp.write(KEY, favs);
    renderAll();
  }

  // ---------- Helpers ----------
  function el(tag, cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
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

  const labelOf = (f) => f.title || hostOf(f.url);

  function faviconUrl(pageUrl) {
    // Chrome's built-in favicon cache: local, no network request.
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', pageUrl);
    u.searchParams.set('size', '64');
    return u.href;
  }

  function iconEl(f, name, cls) {
    if (hasChrome) {
      const img = el('img', cls);
      img.src = faviconUrl(f.url);
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      return img;
    }
    const letter = el('span', cls + ' letter');
    letter.textContent = name.charAt(0).toUpperCase();
    return letter;
  }

  function shotEl(src) {
    const img = el('img', 'shot');
    img.src = src;
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    return img;
  }

  function ctl(cls, action, title, name, svg) {
    const b = el('button', 'ctl ' + cls);
    b.type = 'button';
    b.dataset.action = action;
    b.title = title;
    b.setAttribute('aria-label', `${title} ${name}`);
    b.innerHTML = svg;
    return b;
  }

  // ---------- Rendering ----------
  const isPreview = () => Starp.settings.style === 'preview';

  function shortcutTile(f) {
    const name = labelOf(f);
    const li = el('li', 'fav');
    li.dataset.id = f.id;

    const a = el('a', 'tile');
    a.href = f.url;
    a.title = `${name}\n${f.url}`;
    a.setAttribute('aria-label', name);

    const nameEl = el('span', 'name');
    nameEl.textContent = name;

    if (isPreview()) {
      const thumb = el('div', 'thumb');
      thumb.append(thumbs[f.id] ? shotEl(thumbs[f.id]) : iconEl(f, name, 'bigfav'));
      const meta = el('div', 'meta');
      meta.append(iconEl(f, name, 'smallfav'), nameEl);
      a.append(thumb, meta);
    } else {
      a.append(iconEl(f, name, 'ico'), nameEl);
    }

    li.append(a, ctl('edit', 'edit', 'Edit', name, ICON_EDIT), ctl('delete', 'delete', 'Remove', name, ICON_DEL));
    return li;
  }

  function folderTile(folder) {
    const preview = isPreview();
    const li = el('li', 'fav folder');
    li.dataset.id = folder.id;

    const tile = el('div', 'tile');
    tile.draggable = true;
    tile.dataset.action = 'open';
    tile.title = `${folder.title} (${folder.items.length})`;

    const grid = el('div', preview ? 'thumb mini-grid' : 'mini-grid');
    const n = folder.items.length;
    const shown = n > MAX_MINI ? MAX_MINI - 1 : n;
    for (let i = 0; i < shown; i++) {
      const f = folder.items[i];
      const name = labelOf(f);
      const a = el('a', 'mini');
      a.href = f.url;
      a.dataset.id = f.id;
      a.title = `${name}\n${f.url}`;
      a.setAttribute('aria-label', name);
      a.append(preview && thumbs[f.id] ? shotEl(thumbs[f.id]) : iconEl(f, name, 'miniico'));
      grid.append(a);
    }
    // Keep the 2x2 shape like a phone folder, even with fewer items.
    for (let i = n; i < MAX_MINI; i++) grid.append(el('span', 'mini empty'));
    if (n > MAX_MINI) {
      const more = el('button', 'mini more');
      more.type = 'button';
      more.dataset.action = 'open';
      more.textContent = '+' + (n - shown);
      more.setAttribute('aria-label', `Open folder ${folder.title}`);
      grid.append(more);
    }

    const nameBtn = el('button', 'name folder-name');
    nameBtn.type = 'button';
    nameBtn.dataset.action = 'open';
    nameBtn.textContent = folder.title;
    nameBtn.setAttribute('aria-label', `Open folder ${folder.title}`);

    if (preview) {
      const meta = el('div', 'meta');
      meta.innerHTML = ICON_FOLDER;
      meta.append(nameBtn);
      tile.append(grid, meta);
    } else {
      tile.append(grid, nameBtn);
    }

    li.append(tile,
      ctl('edit', 'open', 'Edit folder', folder.title, ICON_EDIT),
      ctl('delete', 'delete-folder', 'Delete folder', folder.title, ICON_DEL));
    return li;
  }

  function render() {
    const frag = document.createDocumentFragment();
    for (const x of favs) frag.append(x.type === 'folder' ? folderTile(x) : shortcutTile(x));
    rootList.replaceChildren(frag);
  }

  function renderFolderView() {
    const f = openFolderId && locate(openFolderId)?.item;
    if (!f || f.type !== 'folder') { if (fdlg.open) fdlg.close(); return; }
    if (document.activeElement !== fdTitle) fdTitle.value = f.title;
    const frag = document.createDocumentFragment();
    for (const s of f.items) frag.append(shortcutTile(s));
    fdList.replaceChildren(frag);
  }

  function renderAll() {
    render();
    if (openFolderId) renderFolderView();
  }

  // ---------- Preview thumbnails (captured by background.js) ----------
  function loadThumbs() {
    if (!hasChrome || !isPreview()) return;
    const ids = allShortcuts().map((f) => f.id);
    if (!ids.length) return;
    chrome.storage.local.get(ids.map(THUMB)).then((r) => {
      let changed = false;
      for (const id of ids) {
        const src = r[THUMB(id)]?.src;
        if (src && thumbs[id] !== src) { thumbs[id] = src; changed = true; }
      }
      if (changed) renderAll();
    }).catch(() => {});
  }

  function dropThumb(id) {
    delete thumbs[id];
    if (hasChrome) chrome.storage.local.remove(THUMB(id)).catch(() => {});
  }

  // ---------- Actions ----------
  function removeShortcut(id) {
    if (!detach(id)) return;
    dropThumb(id);
    commit();
  }

  function deleteFolder(id) {
    const l = locate(id);
    if (!l || l.item.type !== 'folder') return;
    const n = l.item.items.length;
    if (!confirm(`Delete folder "${l.item.title}" and its ${n} shortcut${n === 1 ? '' : 's'}?`)) return;
    l.arr.splice(l.index, 1);
    for (const s of l.item.items) dropThumb(s.id);
    commit();
  }

  function ungroupFolder(id) {
    const l = locate(id);
    if (!l || l.item.type !== 'folder') return;
    l.arr.splice(l.index, 1, ...l.item.items);
    commit();
  }

  function openFolder(id, rename) {
    const f = locate(id)?.item;
    if (!f || f.type !== 'folder') return;
    openFolderId = id;
    renderFolderView();
    if (!fdlg.open) fdlg.showModal();
    if (rename) { fdTitle.focus(); fdTitle.select(); }
  }

  // Move an item to a drop location: { container: 'root' | folderId, target, pos }
  function move(id, { container, target, pos }) {
    if (pos === 'none' || target === id) return;
    const item = detach(id);
    if (!item) return;
    let created = null;

    if (item.type === 'folder') { // folders only live at the top level
      container = 'root';
      if (pos === 'into') pos = 'after';
    }

    if (pos === 'into') {
      const t = locate(target);
      if (!t) favs.push(item);
      else if (t.item.type === 'folder') t.item.items.push(item);
      else {
        created = { id: uuid(), type: 'folder', title: 'Folder', items: [t.item, item] };
        t.arr.splice(t.index, 1, created);
      }
    } else {
      let arr = favs;
      if (container !== 'root') {
        const f = locate(container)?.item;
        if (f && f.type === 'folder') arr = f.items;
      }
      const idx = target ? arr.findIndex((x) => x.id === target) : -1;
      if (idx < 0) arr.push(item);
      else arr.splice(pos === 'after' ? idx + 1 : idx, 0, item);
    }

    commit();
    if (created) openFolder(created.id, true);
  }

  // ---------- Click handling (main row + folder view) ----------
  function onListClick(e) {
    if (e.target.closest('a.mini')) return; // mini icons open their site directly
    const act = e.target.closest('[data-action]');
    if (!act) return;
    const id = act.closest('.fav')?.dataset.id;
    if (!id) return;
    switch (act.dataset.action) {
      case 'open': openFolder(id); break;
      case 'edit': openDialog(locate(id)?.item); break;
      case 'delete': removeShortcut(id); break;
      case 'delete-folder': deleteFolder(id); break;
    }
  }
  rootList.addEventListener('click', onListClick);
  fdList.addEventListener('click', onListClick);

  // ---------- Drag & drop ----------
  let indicator = { el: null, cls: null };
  function setIndicator(node, pos) {
    const cls = node && (pos === 'before' || pos === 'after' || pos === 'into') ? 'drop-' + pos : null;
    if (indicator.el === node && indicator.cls === cls) return;
    if (indicator.el && indicator.cls) indicator.el.classList.remove(indicator.cls);
    indicator = { el: node, cls };
    if (node && cls) node.classList.add(cls);
  }

  function endDrag() {
    setIndicator(null);
    for (const n of document.querySelectorAll('.dragging')) n.classList.remove('dragging');
    document.documentElement.classList.remove('is-dragging');
    fdOut.classList.remove('over');
    drag = null;
  }

  document.addEventListener('dragstart', (e) => {
    const src = e.target.closest?.('.mini[data-id], .fav > .tile');
    if (!src) return;
    const id = src.classList.contains('mini') ? src.dataset.id : src.parentElement.dataset.id;
    const l = locate(id);
    if (!l) return;
    drag = { id, isFolder: l.item.type === 'folder', drop: null };
    const dt = e.dataTransfer;
    dt.effectAllowed = 'move';
    if (drag.isFolder) dt.setData('text/plain', l.item.title);
    else { dt.setData('text/uri-list', l.item.url); dt.setData('text/plain', l.item.url); }
    // Defer so the drag ghost is captured before the element dims.
    const current = drag;
    requestAnimationFrame(() => {
      if (drag !== current) return;
      src.classList.add('dragging');
      document.documentElement.classList.add('is-dragging');
    });
  });

  document.addEventListener('dragover', (e) => {
    if (!drag) return;
    e.preventDefault(); // never let the browser navigate to a dropped link
    const zone = e.target.closest?.('[data-container]');
    fdOut.classList.toggle('over', zone === fdOut);
    if (!zone) {
      e.dataTransfer.dropEffect = 'none';
      drag.drop = null;
      setIndicator(null);
      return;
    }
    e.dataTransfer.dropEffect = 'move';
    const container = zone.dataset.container === 'folder' ? openFolderId : 'root';
    const li = e.target.closest('.fav');
    let target = null, pos = 'end';
    if (li && zone.contains(li) && zone !== fdOut) {
      target = li.dataset.id;
      if (target === drag.id) pos = 'none';
      else {
        const r = li.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        const canInto = !drag.isFolder && container === 'root';
        pos = canInto && x > 0.25 && x < 0.75 ? 'into' : x < 0.5 ? 'before' : 'after';
      }
    }
    drag.drop = { container, target, pos };
    setIndicator(target ? li : null, pos);
  });

  document.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const { id, drop } = drag;
    endDrag();
    if (drop) move(id, drop);
  });

  document.addEventListener('dragend', endDrag);

  // ---------- Shortcut dialog ----------
  function option(value, text) {
    const o = el('option');
    o.value = value;
    o.textContent = text;
    return o;
  }

  function fillFolderSelect(current) {
    fFolder.replaceChildren(
      option('', 'None'),
      ...folders().map((f) => option(f.id, f.title)),
      option('__new', 'New folder…'),
    );
    fFolder.value = current || '';
    fNew.value = '';
    fNewWrap.hidden = true;
  }

  function openDialog(fav, folderId) {
    editingId = fav ? fav.id : null;
    dlgTitle.textContent = fav ? 'Edit shortcut' : 'Add shortcut';
    fTitle.value = fav ? fav.title : '';
    fUrl.value = fav ? fav.url : '';
    fUrl.setCustomValidity('');
    fDelete.hidden = !fav;
    fillFolderSelect(fav ? locate(fav.id)?.folder?.id : folderId);
    dlg.showModal();
    (fav ? fTitle : fUrl).focus();
  }

  fFolder.addEventListener('change', () => {
    fNewWrap.hidden = fFolder.value !== '__new';
    if (!fNewWrap.hidden) fNew.focus();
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
    const dest = fFolder.value;
    const l = editingId ? locate(editingId) : null;
    const item = l ? l.item : { id: uuid(), title, url };
    if (l) {
      if (item.url !== url) dropThumb(item.id);
      item.title = title;
      item.url = url;
    }

    let destArr = favs;
    if (dest === '__new') {
      const nf = { id: uuid(), type: 'folder', title: fNew.value.trim() || 'Folder', items: [] };
      // A root shortcut turns into the new folder in place; otherwise append.
      if (l && !l.folder) { l.arr.splice(l.index, 1, nf); nf.items.push(item); commit(); return; }
      favs.push(nf);
      destArr = nf.items;
    } else if (dest) {
      const f = locate(dest)?.item;
      if (f && f.type === 'folder') destArr = f.items;
    }

    if (!l) destArr.push(item);
    else if (l.arr !== destArr) { l.arr.splice(l.index, 1); destArr.push(item); }
    commit();
  });

  fCancel.addEventListener('click', () => dlg.close());
  fDelete.addEventListener('click', () => {
    if (editingId) removeShortcut(editingId);
    dlg.close();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  addBtn.addEventListener('click', () => openDialog(null));

  // ---------- Folder view ----------
  fdTitle.addEventListener('change', () => {
    const f = openFolderId && locate(openFolderId)?.item;
    if (!f) return;
    const v = fdTitle.value.trim() || 'Folder';
    fdTitle.value = v;
    if (v !== f.title) { f.title = v; commit(); }
  });
  fdTitle.addEventListener('keydown', (e) => { if (e.key === 'Enter') fdTitle.blur(); });
  fdAdd.addEventListener('click', () => openDialog(null, openFolderId));
  fdClose.addEventListener('click', () => fdlg.close());
  fdUngroup.addEventListener('click', () => { const id = openFolderId; fdlg.close(); ungroupFolder(id); });
  fdDelete.addEventListener('click', () => deleteFolder(openFolderId));
  fdlg.addEventListener('click', (e) => { if (e.target === fdlg) fdlg.close(); });
  fdlg.addEventListener('close', () => { openFolderId = null; });

  // ---------- Sync & settings ----------
  Starp.sync(KEY, () => favs, (v) => {
    favs = sanitize(v);
    renderAll();
    loadThumbs();
  });

  Starp.onSettings((s, prev) => {
    if (s.style !== prev.style) { renderAll(); loadThumbs(); }
  });

  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !isPreview()) return;
      let changed = false;
      for (const k in changes) {
        if (!k.startsWith('thumb:')) continue;
        const id = k.slice(6);
        const src = changes[k].newValue?.src;
        if (src) thumbs[id] = src; else delete thumbs[id];
        changed = true;
      }
      if (changed) renderAll();
    });
  }

  render();
  loadThumbs();
})();
