# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Starp is a Manifest V3 Chrome extension that replaces the new tab page with tiles and favorites over an animated canvas background. It is plain HTML, CSS and JavaScript: no runtime dependencies, build step or test suite. `package.json` exists only for the lint and format tools.

## Developing

- Load it: `chrome://extensions` → Developer mode → Load unpacked → this folder. Open a new tab to see page changes (reload the tab after edits). Reload the extension after changing `manifest.json` or `background.js`.
- Opening `newtab.html` directly as a file also works. `Starp.hasChrome` is then false: letter icons replace favicons (Dashboard Icons still load), and there is no sync or page preview. Keep every `chrome.*` call in page scripts behind that flag.
- `pnpm dev [path]` opens a checkout (default: the current one) in its own throwaway Chrome profile, loaded with example shortcuts from `dev/seed.json`, so worktrees can be tried side by side. `--reset` wipes that profile, `--empty` skips seeding. It loads the extension over the DevTools pipe because branded Chrome ignores `--load-extension`; set `CHROME_PATH` for a non-default binary.
- Install the tools with `pnpm install`. Run `pnpm check` (lint and format check, warnings fail) before finishing a change; `pnpm fmt` and `pnpm lint:fix` apply fixes.
- Formatting is oxfmt (`.oxfmtrc.json`): 80 columns, with `newtab.html` indented 4 spaces. Keep CSS comments above a declaration, because comments between comma-separated values get pulled onto the same line.
- Linting is oxlint (`.oxlintrc.json`) with `no-undef` on. A new script file that uses `Starp` must be added to the override that declares that global.

## Architecture

All markup and CSS live in `newtab.html`. The scripts are classic (not modules), each an IIFE, and share one global, `window.Starp`:

| File             | Role                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `settings.js`    | Loaded blocking in `<head>` so settings apply before first paint. Owns settings and the storage helpers (`read`, `write`, `sync`, `onSettings`). |
| `icons.js`       | Generated index of Dashboard Icons (`pnpm icons` runs `dev/icons.mjs`). Do not edit by hand.                                                     |
| `app.js`         | Tiles and favorites: model, rendering, dialogs, drag and drop.                                                                                   |
| `panel.js`       | Settings popover and the optional host permission request.                                                                                       |
| `backgrounds.js` | Canvas engine and the background scenes.                                                                                                         |
| `background.js`  | Service worker (unrelated to backgrounds) that captures page previews.                                                                           |

### Data and storage

Data keys are `favorites` (`shortcut[]`), `tiles` (`{ id, title, items: shortcut[] }[]`) and `settings`; a shortcut is `{ id, title, url, icon? }`, where `icon` is a Dashboard Icons name or `"favicon"`, and is absent when the icon is matched automatically. Favorites and tiles are separate collections, and nothing is dragged between them.

- `localStorage` gives synchronous reads on page load and is mirrored to `chrome.storage.sync`. `Starp.sync` lets the remote value overwrite the local one whenever they differ.
- Sync write errors are swallowed. Each key is a single sync item (8 KB quota), so an oversized write fails silently and the stale remote value replaces local data on the next load.
- `cleanShortcuts` / `cleanTiles` in `app.js` rebuild objects field by field, so a new field must be added there or it is dropped on load and sync.
- Legacy shapes are still migrated: folders inside `favorites` (before v1.3) and the single `size` / `style` settings (v1.1–1.2). Remote devices may still send them.
- Preview thumbnails are device-local: `chrome.storage.local` under `thumb:<shortcut id>`. `app.js` drops them when a shortcut is removed or its URL changes.
- `background.js` does not load `settings.js`. It reads `chrome.storage.sync` itself, so changes to key names or data shapes must be made there too. It captures only when a style is `preview` and the optional `<all_urls>` permission is granted.

### Rendering

Mutate the arrays, then call `commit("favs" | "tiles")`, which persists and re-renders everything with `replaceChildren`. Listeners are therefore delegated to stable containers and dispatch on `data-action`.

`shortcutEl` serves both the favorites row and the tile dialog (`#td-items`, which uses the _tile_ style and size); `cellEl` / `tileEl` draw tile cards. The add buttons are empty slots shaped like what they create (`renderAddFav`, `renderAddTile`), so shape or size changes to an element need the matching slot change. At rest they are only corner brackets (`.add-btn::before`); on hover or focus the corners grow into a full border and the label and plus appear. The `addStyle` setting picks how they look: `ghost` (default, shown as "Corners") and `accent` differ only in CSS, while `rail` replaces the slot with a bare plus (`.add-rail`). Clicking Add tile swaps the button for `#new-tile`, a card that takes the name in place before the shortcut dialog opens; the tile is only created with its first shortcut.

### Icons

Shortcut icons come from Dashboard Icons (dashboardicons.com, `homarr-labs/dashboard-icons`). `iconName` in `app.js` matches the URL's domain against `icons.js` (`mail.google.com` → `google-mail` alias → `gmail`, `google.com/maps` → `google-maps`); `ICON_HOSTS` covers domains that don't spell their icon. A shortcut's `icon`, set in the dialog's Icon field, overrides the match. Files load from jsDelivr pinned to the indexed commit, so they are cached as immutable. The variant follows the theme (the catalog's `-light` icons are for dark tiles), so a theme change re-renders. A variant that fails to load retries the base icon, then the favicon (or a letter). `pnpm icons` re-indexes the latest catalog and moves the pin.

### Adding a setting

1. Add it to `OPTIONS` and `DEFAULTS` in `settings.js`.
2. Add radios in `newtab.html` with `name` = key and `value` = option; `panel.js` handles them generically. An on/off setting uses `["on", "off"]` options and a `.switch` checkbox with `name` = key (as the `show*` section switches do). `transparency` and `blur` are sliders: their options are the steps as strings, and `panel.js` previews them through `Starp.applySurfaces` while dragging and saves on release.
3. If CSS depends on it, set a `data-*` attribute in `apply()`. If rendered DOM depends on it, re-render from `Starp.onSettings` in `app.js`.

### Styling

- The canvas background doesn't follow the theme: it is dark (`--scene-*`), except for the scenes in `LIGHT_SCENES` (`settings.js`: `metal-light`), which set `data-scene-light`. That flips `--on-scene*` and `--scene-base` (the color behind things drawn on the scene; `--scene-bg` stays dark) and limits `--clear-step` in dark themes too. Anything drawn straight on it (the add buttons' brackets, the gear at rest) uses `--on-scene*` colors, not theme tokens. An add button's hovered slot is a themed surface, like the card it becomes.
- Light theme rules are written twice: under `[data-theme="light"]` and under `@media (prefers-color-scheme: light)` for `[data-theme="auto"]`. Edit both.
- The `mist` theme is a toned-down light theme (mid-gray surfaces, less glare on the dark scenes) with its own full token block. A new color token needs a value there too.
- The `palette` theme is a dark theme that colors the UI like the background. `apply()` sets `data-tint` to `scenePalette`, or to the scene on screen when that is `original`; each `[data-tint]` rule gives four `--tint-*` steps, and the theme's tokens are mixed from those. It is the one theme that also recolors `--on-scene*` and the settings panel's otherwise monochrome accent.
- Surfaces drawn on the page (search bar, tiles, favorites, add slots) use `--card*`, not `--tile*` directly: inside `.stack` those are the theme tokens faded by the `transparency` setting, elsewhere (dialogs) they are opaque. Text, icons and borders never fade. `--clear-step` limits how far light themes go, to keep their dark text readable; a new light theme needs it too. The `blur` setting adds a `backdrop-filter` to the same surfaces, off by default; since it is recomputed on every background frame, `data-blur` is only set when both sliders are above 0.
- The `shape` setting is `brutalist` (default, square corners) or `rounded`. Never write a literal `border-radius`: use the `--r-*` tokens, which are 0 in `brutalist`, in the "Corners" block at the end of the stylesheet. A new element with a border or background needs an entry there. In `rounded` the add buttons' brackets are drawn as a masked border instead of gradients.
- Sizes are tokens split into favorites (`--f-*`) and tiles (`--t-*`), mapped to `--icon`, `--tile-w` and `--card-w` per container.
- The look is flat (after omarchy.org): surfaces opaque by default, 1px solid borders, no shadows or scale-on-hover, and a monospace font (`--mono`). On hover, `.fav > .tile` and `.tcard` paint their border in the theme's `--accent` (which follows the background in the `palette` theme).

### Background scenes

A scene is a factory returning `resize(w, h, dpr)` and `draw(t, dt)`, optionally with `fps` (frame cap) and `scale` (backing-store resolution). To add one, register it in `SCENES`, add it to `OPTIONS.background`, and add its radio.

- Read the scene on screen from `Starp.background`, not `settings.background`: with `bgShuffle` on, `settings.js` picks a random scene per page (never `image`, a light scene only with a light theme, never the previous tab's, tracked device-locally in `localStorage.bgLast`) and leaves the saved setting alone.
- Take colors from `palette` (the `scenePalette` setting), never literals. `PALETTES` holds `original`, each scene's own colors, plus one-hue and mixed-hue palettes built by `tinted()`. A scene reads it once when built; changing the palette rebuilds the scene (`recolor`). A new scene needs its colors in both `ORIGINAL` and `tinted()`. A new palette also needs an entry in `OPTIONS.scenePalette`, a radio, a `.bg-thumb[data-palette]` swatch and a `[data-tint]` rule. A new scene needs a `[data-tint]` rule too, for `original`. The custom image ignores the palette, so its picker is hidden then, unless the `palette` theme uses it.
- Draw in CSS pixels. After changing the context transform, restore it to `dprScale`.
- Avoid per-frame allocations: preallocate typed arrays and batch draws into opacity buckets, as the existing scenes do.
- A scene that computes every pixel (`Metal`) lowers its `scale` to cap the pixel count, evaluates the expensive math on a coarse grid, and maps the interpolated value through a precomputed color ramp.
- The first frame must be complete and cheap, and a resize must not reshuffle it (Chrome often resizes a new tab right after opening it): seed pre-rendered randomness, and keep per-element math in tables, as `Desert` does.
- With reduced motion, only one still frame is rendered (`clock = 10`), so a scene must look complete without animating.

### Technical Considerations

Performance is key, the user should be able to instantly see and click on their shortcuts.
