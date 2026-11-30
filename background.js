// Captures page previews for favorites (only when the "preview" style is on and
// the user granted optional host access). When an active tab finishes loading a
// page that matches a favorite, its visible area is captured, downscaled to a
// small WebP and saved to chrome.storage.local under `thumb:<id>`.
"use strict";

const REFRESH_MS = 60 * 60 * 1000; // re-capture a favorite at most once an hour
const W = 480,
  H = 300; // 16:10 thumbnail

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  // tab.url is only visible with host permission, so this is a no-op otherwise.
  if (
    info.status !== "complete" ||
    !tab.active ||
    !tab.url ||
    !/^https?:/.test(tab.url)
  )
    return;
  maybeCapture(tab).catch(() => {});
});

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

// Best match: the favorite with the longest URL that prefixes the tab URL,
// otherwise any favorite on the same host.
function match(favorites, url) {
  const h = host(url);
  let best = null,
    bestLen = -1,
    hostMatch = null;
  for (const f of favorites) {
    if (!f || typeof f.url !== "string" || host(f.url) !== h) continue;
    hostMatch ??= f;
    if (url.startsWith(f.url) && f.url.length > bestLen) {
      best = f;
      bestLen = f.url.length;
    }
  }
  return best || hostMatch;
}

async function maybeCapture(tab) {
  const { settings, favorites, tiles } = await chrome.storage.sync.get([
    "settings",
    "favorites",
    "tiles",
  ]);
  if (settings?.favStyle !== "preview" && settings?.tileStyle !== "preview")
    return;
  const items = (x) => (x && Array.isArray(x.items) ? x.items : [x]); // tiles (and legacy folders) hold items
  const shortcuts = [
    ...(Array.isArray(favorites) ? favorites.flatMap(items) : []),
    ...(Array.isArray(tiles) ? tiles.flatMap(items) : []),
  ];
  const fav = match(shortcuts, tab.url);
  if (!fav) return;

  const key = "thumb:" + fav.id;
  const prev = (await chrome.storage.local.get(key))[key];
  if (prev && Date.now() - prev.t < REFRESH_MS) return;

  // Give late-rendering content a moment, then make sure the tab is still showing.
  await new Promise((r) => setTimeout(r, 800));
  const cur = await chrome.tabs.get(tab.id).catch(() => null);
  if (!cur || !cur.active || cur.url !== tab.url) return;

  const shot = await chrome.tabs.captureVisibleTab(cur.windowId, {
    format: "jpeg",
    quality: 85,
  });
  const src = await downscale(shot);
  await chrome.storage.local.set({ [key]: { t: Date.now(), src } });
}

async function downscale(dataUrl) {
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const srcH = Math.min(bmp.height, Math.round((bmp.width * H) / W)); // top crop at 16:10
  const canvas = new OffscreenCanvas(W, H);
  const g = canvas.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, bmp.width, srcH, 0, 0, W, H);
  bmp.close();
  const blob = await canvas.convertToBlob({
    type: "image/webp",
    quality: 0.75,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return "data:image/webp;base64," + btoa(bin);
}
