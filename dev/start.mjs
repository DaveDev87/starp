#!/usr/bin/env node
// Opens the extension in a throwaway Chrome profile, one per checkout, so each
// worktree can be tried side by side without touching your real profile.
//
//   pnpm dev                 the checkout you run it from
//   pnpm dev ../other-tree   another worktree
//   pnpm dev --reset         wipe the profile first (fresh seed data)
//   pnpm dev --empty         don't seed: start with no shortcuts
//   pnpm dev --no-favicons   skip visiting the seed sites to cache favicons
//
// Branded Chrome ignores --load-extension, so the extension is loaded over the
// DevTools protocol (Extensions.loadUnpacked, pipe transport only). The
// profile lives in the temp dir and survives restarts; seed data is written
// only while storage holds no favorites or tiles.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const root = resolve(args.find((a) => !a.startsWith("--")) ?? process.cwd());

if (!existsSync(join(root, "manifest.json"))) {
  console.error(`No manifest.json in ${root}`);
  process.exit(1);
}

const CHROME =
  process.env.CHROME_PATH ??
  {
    darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    linux: "google-chrome",
    win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  }[process.platform];

const hash = createHash("sha1").update(root).digest("hex").slice(0, 8);
const profile = join(tmpdir(), "starp-dev", `${basename(root)}-${hash}`);
if (flag("--reset")) rmSync(profile, { recursive: true, force: true });

const seed = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "seed.json")),
);

// ---- Chrome over a CDP pipe: commands on fd 3, events/results on fd 4 ----
const chrome = spawn(
  CHROME,
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-search-engine-choice-screen",
    `--window-name=Starp · ${basename(root)}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
chrome.on("error", (e) => {
  console.error(`Could not start Chrome (${CHROME}): ${e.message}`);
  console.error("Set CHROME_PATH to your Chrome binary.");
  process.exit(1);
});
chrome.on("exit", () => process.exit(0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => chrome.kill());

const [, , , toChrome, fromChrome] = chrome.stdio;
let nextId = 1;
const pending = new Map();
let buf = "";
fromChrome.on("data", (chunk) => {
  buf += chunk;
  let end;
  while ((end = buf.indexOf("\0")) !== -1) {
    const msg = JSON.parse(buf.slice(0, end));
    buf = buf.slice(end + 1);
    const p = pending.get(msg.id);
    if (!p) continue;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  toChrome.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  return new Promise((res, rej) =>
    pending.set(id, { resolve: res, reject: rej }),
  );
}

async function evaluate(sessionId, expression) {
  const r = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page in the first window, attached in flat mode.
async function firstPage() {
  for (let i = 0; i < 50; i++) {
    const { targetInfos } = await send("Target.getTargets");
    const page = targetInfos.find((t) => t.type === "page");
    if (page) return page.targetId;
    await sleep(100);
  }
  throw new Error("No browser window appeared");
}

// Open each seed URL in a background tab once, so Chrome's favicon cache (what
// the extension's _favicon/ endpoint reads) has an icon for it.
async function warmFavicons() {
  const urls = new Set(
    [...seed.favorites, ...seed.tiles.flatMap((t) => t.items)].map(
      (s) => s.url,
    ),
  );
  const tabs = await Promise.all(
    [...urls].map((url) =>
      send("Target.createTarget", { url, background: true }).catch(() => null),
    ),
  );
  await sleep(6000);
  await Promise.all(
    tabs
      .filter(Boolean)
      .map(({ targetId }) =>
        send("Target.closeTarget", { targetId }).catch(() => {}),
      ),
  );
}

async function main() {
  const { id } = await send("Extensions.loadUnpacked", { path: root });
  const newtab = `chrome-extension://${id}/newtab.html`;
  const targetId = await firstPage();
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await send("Page.navigate", { url: newtab }, sessionId);
  await sleep(300);

  const empty = await evaluate(
    sessionId,
    `chrome.storage.sync.get(["favorites", "tiles"])
       .then((r) => !r.favorites?.length && !r.tiles?.length)`,
  );
  let seeded = false;
  if (empty && !flag("--empty")) {
    const data = JSON.stringify({
      favorites: seed.favorites,
      tiles: seed.tiles,
    });
    await evaluate(
      sessionId,
      `(async () => {
         const data = ${data};
         for (const k in data) localStorage.setItem(k, JSON.stringify(data[k]));
         await chrome.storage.sync.set(data);
       })()`,
    );
    seeded = true;
    if (!flag("--no-favicons")) {
      console.log("Caching favicons for the seed sites…");
      await warmFavicons();
    }
    await send("Page.reload", {}, sessionId);
  }
  await send("Target.detachFromTarget", { sessionId });

  console.log(`Starp dev · ${root}`);
  console.log(`  profile   ${profile}`);
  console.log(`  new tab   ${newtab}`);
  if (seeded) console.log("  seeded example shortcuts");
  console.log(
    "Reload the tab after page edits. To reload the extension (manifest or " +
      "background.js changes), use chrome://extensions or restart this. " +
      "Ctrl+C closes Chrome.",
  );
}

main().catch((e) => {
  console.error(e.message);
  chrome.kill();
  process.exit(1);
});
