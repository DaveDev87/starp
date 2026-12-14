// Tiles and favorites — two fully separate collections.
//
//   favorites: shortcut[]                        (row 2)
//   tiles:     { id, title, items: shortcut[] }[] (row 1)
//   shortcut:  { id, title, url, icon? }
//
// icon is a Dashboard Icons name, or "favicon" for the site's own icon;
// without it the icon is matched from the URL.
//
// A tile shows its title on top and a grid of directly clickable icons; clicking
// the tile itself (title, background or "+N") opens the tile view to manage it.
// Drag & drop: favorites reorder among favorites, tiles among tiles, and tile
// items within / between tiles. Nothing crosses between the two rows.
(() => {
  "use strict";

  const { hasChrome } = Starp;
  const FKEY = "favorites";
  const TKEY = "tiles";
  const THUMB = (id) => "thumb:" + id;

  const $ = (id) => document.getElementById(id);
  const favList = $("favs");
  const tileList = $("tiles");
  const addFavBtn = $("add-fav");
  const addTileBtn = $("add-tile");
  // Shortcut dialog
  const dlg = $("dlg");
  const form = $("form");
  const dlgTitle = $("dlg-title");
  const fTitle = $("f-title");
  const fUrl = $("f-url");
  const fIcon = $("f-icon");
  const fIconPreview = $("f-icon-preview");
  const fIconList = $("f-icons");
  const fDelete = $("f-delete");
  const fCancel = $("f-cancel");
  // Tile view
  const tdlg = $("tdlg");
  const tdTitle = $("td-title");
  const tdList = $("td-items");
  const tdAdd = $("td-add");
  const tdClose = $("td-close");
  const tdDelete = $("td-delete");

  const ICON_EDIT =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
  const ICON_DEL =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  let favs = [];
  let tiles = [];
  let thumbs = {}; // shortcut id -> data URL (preview style)
  // { id } when editing; { tileId|null } when adding; { newTile } when the
  // shortcut starts a new tile (a tile never exists without a shortcut).
  let editing = null;
  let openTileId = null; // tile shown in the tile view
  let drag = null; // { kind: 'fav'|'tile'|'item', id, drop }

  // ---------- Model ----------
  function isShortcut(x) {
    return (
      !!x &&
      typeof x.id === "string" &&
      typeof x.url === "string" &&
      x.type !== "folder"
    );
  }

  function cleanShortcuts(v) {
    return Array.isArray(v)
      ? v.filter(isShortcut).map(({ id, title, url, icon }) => {
          const f = { id, title: String(title || ""), url };
          if (typeof icon === "string" && icon) f.icon = icon;
          return f;
        })
      : [];
  }

  // Tiles always hold at least one shortcut; empty ones are dropped.
  function cleanTiles(v) {
    return Array.isArray(v)
      ? v
          .filter((t) => t && typeof t.id === "string")
          .map((t) => ({
            id: t.id,
            title: String(t.title || "Tile"),
            items: cleanShortcuts(t.items),
          }))
          .filter((t) => t.items.length)
      : [];
  }

  // Before v1.3, folders lived inside the favorites list. Split them out.
  function splitLegacy(v) {
    const plain = [],
      folders = [];
    if (Array.isArray(v))
      for (const x of v) (x && x.type === "folder" ? folders : plain).push(x);
    return { favs: cleanShortcuts(plain), folders: cleanTiles(folders) };
  }

  function adoptFolders(folders) {
    for (const f of folders)
      if (!tiles.some((t) => t.id === f.id)) tiles.push(f);
  }

  {
    const legacy = splitLegacy(Starp.read(FKEY, []));
    favs = legacy.favs;
    tiles = cleanTiles(Starp.read(TKEY, []));
    if (legacy.folders.length) {
      adoptFolders(legacy.folders);
      Starp.write(FKEY, favs);
      Starp.write(TKEY, tiles);
    }
  }

  const findIn = (arr, id) => {
    const index = arr.findIndex((x) => x.id === id);
    return index < 0 ? null : { item: arr[index], arr, index };
  };
  const findFav = (id) => findIn(favs, id);
  const findTile = (id) => findIn(tiles, id);
  function findItem(id) {
    for (const tile of tiles) {
      const l = findIn(tile.items, id);
      if (l) return { ...l, tile };
    }
    return null;
  }
  const findShortcut = (id) => findFav(id) || findItem(id);
  const allShortcuts = () => [...favs, ...tiles.flatMap((t) => t.items)];
  const uuid = () => crypto.randomUUID();

  function insert(arr, item, target, pos) {
    const idx = target ? arr.findIndex((x) => x.id === target) : -1;
    if (idx < 0) arr.push(item);
    else arr.splice(pos === "after" ? idx + 1 : idx, 0, item);
  }

  // Persist what changed and re-render.
  function commit(which) {
    if (which !== "tiles") Starp.write(FKEY, favs);
    if (which !== "favs") Starp.write(TKEY, tiles);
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
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s;
    try {
      return new URL(s).href;
    } catch {
      return null;
    }
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  }

  const labelOf = (f) => f.title || hostOf(f.url);

  function faviconUrl(pageUrl) {
    // Chrome's built-in favicon cache: local, no network request.
    const u = new URL(chrome.runtime.getURL("/_favicon/"));
    u.searchParams.set("pageUrl", pageUrl);
    u.searchParams.set("size", "64");
    return u.href;
  }

  // ---------- Dashboard Icons ----------
  // Shortcuts show a Dashboard Icons (dashboardicons.com) icon matched from
  // their domain, in its variant for the theme's tiles. icons.js indexes the
  // catalog; files come from jsDelivr at that commit and are cached as
  // immutable. No match, or a failed load, falls back to the favicon.
  const dash = (() => {
    const d = Starp.dashIcons;
    const files = new Map(); // name -> "svg/name.svg"
    const colors = new Map(); // name -> [on dark tiles, on light tiles]
    const aliases = new Map();
    for (const f of d.files.split(" ")) {
      const m = /\.(webp|png)$/.exec(f);
      if (m) files.set(f.slice(0, m.index), `${m[1]}/${f}`);
      else files.set(f, `svg/${f}.svg`);
    }
    for (const e of d.colors.split(" ")) {
      const [n, v] = e.split("=");
      colors.set(n, v.split(","));
    }
    for (const e of d.aliases.split(" ")) {
      const [a, n] = e.split("=");
      aliases.set(a, n);
    }
    return {
      cdn: `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@${d.rev}/`,
      files,
      colors,
      aliases,
    };
  })();

  // Sites whose domain doesn't spell their icon's name.
  const ICON_HOSTS = {
    "news.ycombinator.com": "hacker-news",
    "outlook.live.com": "microsoft-outlook",
    "outlook.office.com": "microsoft-outlook",
    "outlook.office365.com": "microsoft-outlook",
    "onedrive.live.com": "microsoft-onedrive",
    "office.com": "microsoft-office",
    "trello.com": "atlassian-trello",
  };

  const iconNames = new Map(); // host + first path segment -> name | null
  function iconName(pageUrl) {
    let u;
    try {
      u = new URL(pageUrl);
    } catch {
      return null;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.replace(/^www\./, "");
    const seg = u.pathname.split("/")[1].toLowerCase();
    const key = host + "/" + seg;
    if (iconNames.has(key)) return iconNames.get(key);

    let name = null;
    // IP addresses and localhost name nothing.
    if (!/^[\d.]+$|^\[|^localhost$/.test(host)) {
      const labels = host.split(".");
      if (labels.length > 1) labels.pop(); // TLD
      // Second-level suffixes such as co.uk or com.au.
      if (
        labels.length > 1 &&
        /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-1))
      )
        labels.pop();
      const site = labels.pop();
      // mail.google.com -> google-mail, google.com/maps -> google-maps, ...
      const cands = [ICON_HOSTS[host], host.replaceAll(".", "-")];
      for (const sub of labels.toReversed())
        cands.push(`${site}-${sub}`, `${sub}-${site}`);
      if (/^[a-z0-9-]+$/.test(seg)) cands.push(`${site}-${seg}`);
      cands.push(site);
      for (const c of cands) {
        if (!c) continue;
        name = dash.files.has(c) ? c : (dash.aliases.get(c) ?? null);
        if (name) break;
      }
    }
    iconNames.set(key, name);
    return name;
  }

  // A typed icon name or alias as its catalog name, else null.
  const FAVICON = "favicon";
  function resolveIcon(v) {
    const n = v
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    return dash.files.has(n) ? n : (dash.aliases.get(n) ?? null);
  }

  // The catalog icon a shortcut shows, or null for its favicon. A chosen
  // icon missing from the catalog (after re-indexing) falls back to matching.
  function shortcutIcon(f) {
    if (f.icon === FAVICON) return null;
    return (f.icon && resolveIcon(f.icon)) || iconName(f.url);
  }

  const darkScheme = matchMedia("(prefers-color-scheme: dark)");
  const darkTiles = () =>
    Starp.settings.theme === "dark" ||
    (Starp.settings.theme === "auto" && darkScheme.matches);

  // Dashboard Icon URLs for a shortcut, best first: the theme's variant, then
  // the base icon (some catalog variants are broken). Empty with no match.
  function dashUrls(f) {
    const name = shortcutIcon(f);
    if (!name) return [];
    const v = dash.colors.get(name);
    const file = v ? v[darkTiles() ? 0 : 1] : name;
    const urls = [file, name].map((n) => dash.cdn + dash.files.get(n));
    return urls[0] === urls[1] ? [urls[0]] : urls;
  }

  function fallbackIconEl(f, name, cls) {
    if (hasChrome) {
      const img = el("img", cls);
      img.src = faviconUrl(f.url);
      img.alt = "";
      img.decoding = "async";
      img.draggable = false;
      return img;
    }
    const letter = el("span", cls + " letter");
    letter.textContent = name.charAt(0).toUpperCase();
    return letter;
  }

  function iconEl(f, name, cls) {
    const urls = dashUrls(f);
    if (!urls.length) return fallbackIconEl(f, name, cls);
    const img = el("img", cls + " dash");
    // Same CORS mode as iconColor's copy, so both share one cached response.
    img.crossOrigin = "anonymous";
    img.src = urls[0];
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    let next = 1;
    img.onerror = () => {
      if (next < urls.length) img.src = urls[next++];
      else img.replaceWith(fallbackIconEl(f, name, cls));
    };
    return img;
  }

  function shotEl(src) {
    const img = el("img", "shot");
    img.src = src;
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    return img;
  }

  function ctl(cls, action, title, name, svg) {
    const b = el("button", "ctl " + cls);
    b.type = "button";
    b.dataset.action = action;
    b.title = title;
    b.setAttribute("aria-label", `${title} ${name}`);
    b.innerHTML = svg;
    return b;
  }

  // ---------- Rendering ----------
  // A shortcut tile (favorites row and tile view).
  function shortcutEl(f, style) {
    const name = labelOf(f);
    const li = el("li", "fav");
    li.dataset.id = f.id;

    const a = el("a", "tile");
    a.href = f.url;
    a.title = `${name}\n${f.url}`;
    a.setAttribute("aria-label", name);

    const nameEl = el("span", "name");
    nameEl.textContent = name;

    if (style === "preview") {
      const thumb = el("div", "thumb");
      thumb.append(
        thumbs[f.id] ? shotEl(thumbs[f.id]) : iconEl(f, name, "bigfav"),
      );
      const meta = el("div", "meta");
      meta.append(iconEl(f, name, "smallfav"), nameEl);
      a.append(thumb, meta);
    } else {
      a.append(iconEl(f, name, "ico"), nameEl);
    }
    spotFromItems(a, [f]);

    li.append(
      a,
      ctl("edit", "edit", "Edit", name, ICON_EDIT),
      ctl("delete", "delete", "Remove", name, ICON_DEL),
    );
    return li;
  }

  // One directly clickable icon inside a tile card.
  function cellEl(f, style) {
    const name = labelOf(f);
    const a = el("a", "cell");
    a.href = f.url;
    a.dataset.id = f.id;
    a.title = `${name}\n${f.url}`;
    a.setAttribute("aria-label", name);
    if (style === "preview") {
      const th = el("span", "cthumb");
      th.append(thumbs[f.id] ? shotEl(thumbs[f.id]) : iconEl(f, name, "cico"));
      a.append(th);
    } else {
      a.append(iconEl(f, name, "cico"));
    }
    if (style !== "icon") {
      const l = el("span", "clabel");
      l.textContent = name;
      a.append(l);
    }
    return a;
  }

  function tileEl(t) {
    const { tileStyle, tileGrid } = Starp.settings;
    const cap = Number(tileGrid) ** 2;
    const li = el("li", "fav tilecard");
    li.dataset.id = t.id;

    const card = el("div", "tcard");
    card.draggable = true;
    card.dataset.action = "open";

    const head = el("div", "thead");
    const title = el("button", "ttitle");
    title.type = "button";
    title.dataset.action = "open";
    title.textContent = t.title;
    title.setAttribute("aria-label", `Open tile ${t.title}`);
    const count = el("span", "tcount");
    count.textContent = String(t.items.length);
    head.append(title, count);

    const grid = el("div", "tgrid");
    const n = t.items.length;
    const shown = n > cap ? cap - 1 : n;
    for (let i = 0; i < shown; i++) grid.append(cellEl(t.items[i], tileStyle));
    if (n > cap) {
      const more = el("button", "cell more");
      more.type = "button";
      more.dataset.action = "open";
      more.setAttribute("aria-label", `Show all ${n} in ${t.title}`);
      const box = el("span", tileStyle === "preview" ? "cthumb" : "cico");
      box.textContent = "+" + (n - shown);
      more.append(box);
      grid.append(more);
    } else {
      for (let i = n; i < cap; i++) grid.append(el("span", "cell empty"));
    }

    card.append(head, grid);
    spotFromItems(card, t.items.slice(0, shown));
    li.append(
      card,
      ctl("edit", "open", "Edit tile", t.title, ICON_EDIT),
      ctl("delete", "delete-tile", "Delete tile", t.title, ICON_DEL),
    );
    return li;
  }

  // ---------- Icon colors (tile spotlight) ----------
  // An icon's dominant color: the average of its opaque pixels, weighted
  // toward saturated ones so grey/white backgrounds don't wash it out.
  // null for monochrome icons, letters or load failures. Read from the base
  // Dashboard Icon (variants only swap greys), else the favicon.
  const iconColors = new Map(); // icon src -> Promise<string|null>
  function iconColor(f) {
    const src = dashUrls(f).at(-1) ?? (hasChrome ? faviconUrl(f.url) : null);
    if (!src) return Promise.resolve(null);
    let p = iconColors.get(src);
    if (p) return p;
    p = new Promise((resolve) => {
      const img = new Image();
      // jsDelivr allows CORS, so the canvas stays readable.
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const N = 16;
          const c = document.createElement("canvas");
          c.width = c.height = N;
          const ctx = c.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, N, N);
          const d = ctx.getImageData(0, 0, N, N).data;
          let r = 0,
            g = 0,
            b = 0,
            w = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 128) continue;
            const max = Math.max(d[i], d[i + 1], d[i + 2]);
            const min = Math.min(d[i], d[i + 1], d[i + 2]);
            const sat = max ? (max - min) / max : 0;
            if (sat < 0.25 || max < 40) continue; // grey, white or near-black
            const k = sat * sat;
            r += d[i] * k;
            g += d[i + 1] * k;
            b += d[i + 2] * k;
            w += k;
          }
          resolve(
            w
              ? `rgb(${Math.round(r / w)} ${Math.round(g / w)} ${Math.round(b / w)})`
              : null,
          );
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
    iconColors.set(src, p);
    return p;
  }

  // Paint a card's spotlight with its shortcuts' colors (a favorite: its own
  // favicon; a tile: the visible ones). No usable color keeps the default --spot.
  function spotFromItems(card, items) {
    Promise.all(items.map(iconColor)).then((list) => {
      const colors = [...new Set(list.filter(Boolean))];
      if (!colors.length) return;
      card.style.setProperty("--spot-tint", colors[0]);
      card.style.setProperty(
        "--spot-fill",
        colors.length === 1
          ? colors[0]
          : `conic-gradient(from 45deg, ${colors.join(", ")}, ${colors[0]})`,
      );
    });
  }

  // The add buttons are faint frosted skeletons of what they create, shaped to
  // match the current style so they sit in the row like the next item; the
  // accent style only recolors them (CSS). The rail style is a bare plus.
  const isRail = (btn) => {
    if (Starp.settings.addStyle !== "rail") return false;
    btn.className = "add-btn add-rail";
    btn.innerHTML = ICON_PLUS;
    return true;
  };
  const ICON_PLUS =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  const skelBar = (text) => {
    const s = el("span", "sk-bar");
    s.textContent = text;
    return s;
  };
  const skelPlus = (cls) => {
    const s = el("span", cls);
    s.innerHTML = ICON_PLUS;
    return s;
  };

  // Shortcut skeleton, for the favorites row and the tile dialog.
  function renderAddFav(btn, style, label) {
    if (isRail(btn)) return;
    btn.className = "add-btn add-fav style-" + style;
    if (style === "preview") {
      const meta = el("span", "sk-meta");
      meta.append(el("span", "sk-dot"), skelBar(label));
      btn.replaceChildren(skelPlus("sk-thumb"), meta);
    } else {
      btn.replaceChildren(skelPlus("sk-ico"));
      if (style !== "icon") btn.append(skelBar("Add"));
    }
  }

  function renderAddTile(style, cap) {
    if (isRail(addTileBtn)) return;
    addTileBtn.className = "add-btn add-tile style-" + style;
    const head = el("span", "thead");
    head.append(skelBar("Add tile"));
    const grid = el("span", "tgrid");
    for (let i = 0; i < cap; i++) grid.append(el("span", "cell empty"));
    addTileBtn.replaceChildren(head, grid, skelPlus("sk-plus"));
  }

  function renderFavs() {
    const style = Starp.settings.favStyle;
    favList.className = "fav-list style-" + style;
    favList.replaceChildren(...favs.map((f) => shortcutEl(f, style)));
    renderAddFav(addFavBtn, style, "Add favorite");
  }

  function renderTiles() {
    const { tileStyle, tileGrid } = Starp.settings;
    tileList.className = "tile-list style-" + tileStyle;
    tileList.replaceChildren(...tiles.map(tileEl));
    renderAddTile(tileStyle, Number(tileGrid) ** 2);
  }

  function renderTileView() {
    const t = openTileId && findTile(openTileId)?.item;
    if (!t) {
      if (tdlg.open) tdlg.close();
      return;
    }
    if (document.activeElement !== tdTitle) tdTitle.value = t.title;
    const style = Starp.settings.tileStyle;
    tdList.className = "fav-list style-" + style;
    tdList.replaceChildren(...t.items.map((f) => shortcutEl(f, style)));
    renderAddFav(tdAdd, style, "Add shortcut");
  }

  function renderAll() {
    renderTiles();
    renderFavs();
    if (openTileId) renderTileView();
  }

  // ---------- Preview thumbnails (captured by background.js) ----------
  const anyPreview = () =>
    Starp.settings.favStyle === "preview" ||
    Starp.settings.tileStyle === "preview";

  function loadThumbs() {
    if (!hasChrome || !anyPreview()) return;
    const ids = allShortcuts().map((f) => f.id);
    if (!ids.length) return;
    chrome.storage.local
      .get(ids.map(THUMB))
      .then((r) => {
        let changed = false;
        for (const id of ids) {
          const src = r[THUMB(id)]?.src;
          if (src && thumbs[id] !== src) {
            thumbs[id] = src;
            changed = true;
          }
        }
        if (changed) renderAll();
      })
      .catch(() => {});
  }

  function dropThumb(id) {
    delete thumbs[id];
    if (hasChrome) chrome.storage.local.remove(THUMB(id)).catch(() => {});
  }

  // ---------- Actions ----------
  // A tile left without shortcuts goes away with its last one.
  function dropIfEmpty(tile) {
    if (tile.items.length) return;
    const l = findTile(tile.id);
    if (l) tiles.splice(l.index, 1);
  }

  function removeShortcut(id) {
    const l = findShortcut(id);
    if (!l) return;
    l.arr.splice(l.index, 1);
    dropThumb(id);
    if (l.tile) dropIfEmpty(l.tile);
    commit(l.tile ? "tiles" : "favs");
  }

  function deleteTile(id) {
    const l = findTile(id);
    if (!l) return;
    const n = l.item.items.length;
    if (
      !confirm(
        `Delete tile "${l.item.title}" and its ${n} shortcut${n === 1 ? "" : "s"}?`,
      )
    )
      return;
    tiles.splice(l.index, 1);
    for (const s of l.item.items) dropThumb(s.id);
    commit("tiles");
  }

  function openTile(id, rename) {
    if (!findTile(id)) return;
    openTileId = id;
    renderTileView();
    if (!tdlg.open) tdlg.showModal();
    if (rename) {
      tdTitle.focus();
      tdTitle.select();
    }
  }

  function move({ kind, id }, { target, pos, tileId }) {
    if (pos === "none" || target === id) return;
    if (kind === "fav") {
      const l = findFav(id);
      if (!l) return;
      favs.splice(l.index, 1);
      insert(favs, l.item, target, pos);
      commit("favs");
    } else if (kind === "tile") {
      const l = findTile(id);
      if (!l) return;
      tiles.splice(l.index, 1);
      insert(tiles, l.item, target, pos);
      commit("tiles");
    } else {
      const l = findItem(id);
      if (!l) return;
      l.arr.splice(l.index, 1);
      const dest = findTile(tileId)?.item || l.tile;
      insert(dest.items, l.item, pos === "into" ? null : target, pos);
      dropIfEmpty(l.tile);
      commit("tiles");
    }
  }

  // ---------- Clicks ----------
  function onShortcutClick(e) {
    const act = e.target.closest("[data-action]");
    const id = act?.closest(".fav")?.dataset.id;
    if (!id) return;
    if (act.dataset.action === "edit") openDialog(findShortcut(id)?.item);
    else if (act.dataset.action === "delete") removeShortcut(id);
  }
  favList.addEventListener("click", onShortcutClick);
  tdList.addEventListener("click", onShortcutClick);

  tileList.addEventListener("click", (e) => {
    if (e.target.closest("a.cell")) return; // icons open their site directly
    const act = e.target.closest("[data-action]");
    const id = act?.closest(".fav")?.dataset.id;
    if (!id) return;
    if (act.dataset.action === "open") openTile(id);
    else if (act.dataset.action === "delete-tile") deleteTile(id);
  });

  addFavBtn.addEventListener("click", () => openDialog(null, null));
  addTileBtn.addEventListener("click", () => openDialog(null, null, true));

  // ---------- Drag & drop ----------
  let indicator = { el: null, cls: null };
  function setIndicator(node, pos) {
    const cls =
      node && (pos === "before" || pos === "after" || pos === "into")
        ? "drop-" + pos
        : null;
    if (indicator.el === node && indicator.cls === cls) return;
    if (indicator.el && indicator.cls)
      indicator.el.classList.remove(indicator.cls);
    indicator = { el: node, cls };
    if (node && cls) node.classList.add(cls);
  }

  function endDrag() {
    setIndicator(null);
    for (const n of document.querySelectorAll(".dragging"))
      n.classList.remove("dragging");
    document.documentElement.classList.remove("is-dragging");
    drag = null;
  }

  const SOURCES =
    ".cell[data-id], #favs > .fav > .tile, #tiles > .fav > .tcard, #td-items > .fav > .tile";

  document.addEventListener("dragstart", (e) => {
    const src = e.target.closest?.(SOURCES);
    if (!src) return;
    let kind, id;
    if (src.classList.contains("cell")) {
      kind = "item";
      id = src.dataset.id;
    } else {
      id = src.parentElement.dataset.id;
      kind = src.closest("#favs")
        ? "fav"
        : src.closest("#tiles")
          ? "tile"
          : "item";
    }
    drag = { kind, id, drop: null };
    const dt = e.dataTransfer;
    dt.effectAllowed = "move";
    const s = kind === "tile" ? null : findShortcut(id)?.item;
    if (s) {
      dt.setData("text/uri-list", s.url);
      dt.setData("text/plain", s.url);
    } else dt.setData("text/plain", findTile(id)?.item.title || "");
    const current = drag;
    requestAnimationFrame(() => {
      if (drag !== current) return;
      src.classList.add("dragging");
      document.documentElement.classList.add("is-dragging");
    });
  });

  const side = (node, e) => {
    const r = node.getBoundingClientRect();
    return e.clientX - r.left < r.width / 2 ? "before" : "after";
  };

  // Work out where the current drag would land: { drop, mark, pos }.
  function dropAt(e) {
    const t = e.target;
    if (!t.closest) return null;
    if (drag.kind === "fav" || drag.kind === "tile") {
      const isFav = drag.kind === "fav";
      if (!t.closest(isFav ? "#favs-row" : "#tiles-row")) return null;
      const li = t.closest(isFav ? "#favs > .fav" : "#tiles > .fav");
      if (!li) return { drop: { target: null, pos: "end" } };
      const pos = li.dataset.id === drag.id ? "none" : side(li, e);
      return { drop: { target: li.dataset.id, pos }, mark: li, pos };
    }
    // Tile items: within the open tile view…
    if (t.closest("#td-body")) {
      const li = t.closest("#td-items > .fav");
      if (!li)
        return { drop: { tileId: openTileId, target: null, pos: "end" } };
      const pos = li.dataset.id === drag.id ? "none" : side(li, e);
      return {
        drop: { tileId: openTileId, target: li.dataset.id, pos },
        mark: li,
        pos,
      };
    }
    // …or onto a tile card on the page (a specific slot, or anywhere = append).
    const card = t.closest("#tiles > .fav");
    if (!card) return null;
    const cell = t.closest(".cell[data-id]");
    if (cell) {
      const pos = cell.dataset.id === drag.id ? "none" : side(cell, e);
      return {
        drop: { tileId: card.dataset.id, target: cell.dataset.id, pos },
        mark: cell,
        pos,
      };
    }
    return {
      drop: { tileId: card.dataset.id, target: null, pos: "into" },
      mark: card,
      pos: "into",
    };
  }

  document.addEventListener("dragover", (e) => {
    if (!drag) return;
    e.preventDefault(); // never let the browser navigate to a dropped link
    const r = dropAt(e);
    e.dataTransfer.dropEffect = r ? "move" : "none";
    drag.drop = r ? r.drop : null;
    setIndicator(r?.mark || null, r?.pos);
  });

  document.addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    const d = drag;
    endDrag();
    if (d.drop) move(d, d.drop);
  });

  document.addEventListener("dragend", endDrag);

  // ---------- Shortcut dialog ----------
  function openDialog(item, tileId, newTile = false) {
    editing = item ? { id: item.id } : { tileId, newTile };
    const tile = tileId && findTile(tileId)?.item;
    dlgTitle.textContent = item
      ? "Edit shortcut"
      : newTile
        ? "New tile"
        : tile
          ? `Add to “${tile.title}”`
          : "Add favorite";
    fTitle.value = item ? item.title : "";
    fUrl.value = item ? item.url : "";
    fUrl.setCustomValidity("");
    fIcon.value = item?.icon ?? "";
    fIcon.setCustomValidity("");
    // Suggestions for the icon field, built on first use.
    if (!fIconList.childElementCount)
      fIconList.append(
        ...[FAVICON, ...dash.files.keys()].map((n) => {
          const o = document.createElement("option");
          o.value = n;
          return o;
        }),
      );
    updateIconField();
    fDelete.hidden = !item;
    dlg.showModal();
    (item ? fTitle : fUrl).focus();
  }

  // The icon field's value as stored: "" (automatic), "favicon" or a catalog
  // name; null when it names no icon.
  function iconInput() {
    const v = fIcon.value.trim();
    if (!v) return "";
    return v.toLowerCase() === FAVICON ? FAVICON : resolveIcon(v);
  }

  // Show the automatic match as the placeholder and preview the icon the
  // shortcut will get.
  function updateIconField() {
    const url = normalizeUrl(fUrl.value);
    const auto = url && iconName(url);
    fIcon.placeholder = auto ? `Automatic: ${auto}` : "Automatic: site icon";
    if (!url) {
      fIconPreview.replaceChildren();
      return;
    }
    const icon = iconInput() || undefined;
    const name = fTitle.value.trim() || hostOf(url);
    fIconPreview.replaceChildren(iconEl({ url, icon }, name, "pico"));
  }

  fUrl.addEventListener("input", () => {
    fUrl.setCustomValidity("");
    updateIconField();
  });
  fIcon.addEventListener("input", () => {
    fIcon.setCustomValidity("");
    updateIconField();
  });

  form.addEventListener("submit", (e) => {
    const url = normalizeUrl(fUrl.value);
    if (!url) {
      e.preventDefault();
      fUrl.setCustomValidity("Enter a valid URL");
      fUrl.reportValidity();
      return;
    }
    const icon = iconInput();
    if (icon === null) {
      e.preventDefault();
      fIcon.setCustomValidity("No icon by that name on dashboardicons.com");
      fIcon.reportValidity();
      return;
    }
    const title = fTitle.value.trim();
    if (editing.id) {
      const l = findShortcut(editing.id);
      if (!l) return;
      if (l.item.url !== url) dropThumb(l.item.id);
      l.item.title = title;
      l.item.url = url;
      if (icon) l.item.icon = icon;
      else delete l.item.icon;
      commit(l.tile ? "tiles" : "favs");
    } else {
      const item = { id: uuid(), title, url, ...(icon ? { icon } : {}) };
      const tile = editing.tileId && findTile(editing.tileId)?.item;
      if (editing.newTile) {
        const t = { id: uuid(), title: "New tile", items: [item] };
        tiles.push(t);
        commit("tiles");
        // Let this dialog close (and restore focus) before naming the tile.
        dlg.addEventListener("close", () => openTile(t.id, true), {
          once: true,
        });
      } else if (tile) {
        tile.items.push(item);
        commit("tiles");
      } else {
        favs.push(item);
        commit("favs");
      }
    }
  });

  fCancel.addEventListener("click", () => dlg.close());
  fDelete.addEventListener("click", () => {
    if (editing?.id) removeShortcut(editing.id);
    dlg.close();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });

  // ---------- Tile view ----------
  tdTitle.addEventListener("change", () => {
    const t = openTileId && findTile(openTileId)?.item;
    if (!t) return;
    const v = tdTitle.value.trim() || "Tile";
    tdTitle.value = v;
    if (v !== t.title) {
      t.title = v;
      commit("tiles");
    }
  });
  tdTitle.addEventListener("keydown", (e) => {
    if (e.key === "Enter") tdTitle.blur();
  });
  tdAdd.addEventListener("click", () => openDialog(null, openTileId));
  tdClose.addEventListener("click", () => tdlg.close());
  tdDelete.addEventListener("click", () => deleteTile(openTileId));
  tdlg.addEventListener("click", (e) => {
    if (e.target === tdlg) tdlg.close();
  });
  tdlg.addEventListener("close", () => {
    openTileId = null;
  });

  // ---------- Sync & settings ----------
  Starp.sync(
    FKEY,
    () => favs,
    (v) => {
      const r = splitLegacy(v); // another device may still send folders
      favs = r.favs;
      if (r.folders.length) {
        adoptFolders(r.folders);
        Starp.write(FKEY, favs);
        Starp.write(TKEY, tiles);
      }
      renderAll();
      loadThumbs();
    },
  );

  Starp.sync(
    TKEY,
    () => tiles,
    (v) => {
      tiles = cleanTiles(v);
      renderAll();
      loadThumbs();
    },
  );

  Starp.onSettings((s, prev) => {
    if (
      s.favStyle !== prev.favStyle ||
      s.tileStyle !== prev.tileStyle ||
      s.tileGrid !== prev.tileGrid ||
      s.addStyle !== prev.addStyle ||
      s.theme !== prev.theme
    ) {
      renderAll();
      loadThumbs();
    }
  });
  // Icons have variants for light and dark tiles.
  darkScheme.addEventListener("change", () => {
    if (Starp.settings.theme === "auto") renderAll();
  });

  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !anyPreview()) return;
      let changed = false;
      for (const k in changes) {
        if (!k.startsWith("thumb:")) continue;
        const id = k.slice(6);
        const src = changes[k].newValue?.src;
        if (src) thumbs[id] = src;
        else delete thumbs[id];
        changed = true;
      }
      if (changed) renderAll();
    });
  }

  // ---------- Spotlight border ----------
  // Feed each tile/favorite the pointer position in its own coordinates; the
  // CSS ring gradient is centered there, so nearby borders light up together.
  const SPOT_SEL = ".fav > .tile, .tcard, .search, .add-btn";
  let spotX = null;
  let spotY = null;
  let spotFrame = 0;
  function paintSpot() {
    spotFrame = 0;
    for (const n of document.querySelectorAll(SPOT_SEL)) {
      if (spotX === null) {
        n.style.removeProperty("--mx");
        n.style.removeProperty("--my");
        continue;
      }
      const r = n.getBoundingClientRect();
      n.style.setProperty("--mx", spotX - r.left + "px");
      n.style.setProperty("--my", spotY - r.top + "px");
    }
  }
  const queueSpot = () => {
    if (!spotFrame) spotFrame = requestAnimationFrame(paintSpot);
  };
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return;
      spotX = e.clientX;
      spotY = e.clientY;
      queueSpot();
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", () => {
    spotX = spotY = null;
    queueSpot();
  });
  // Elements move under a still pointer when scrolling or re-rendering.
  document.addEventListener("scroll", queueSpot, {
    passive: true,
    capture: true,
  });
  new MutationObserver(queueSpot).observe(document.body, {
    childList: true,
    subtree: true,
  });

  renderAll();
  loadThumbs();
})();
