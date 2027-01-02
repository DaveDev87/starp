# Starp

A fast, not so minimal Chrome new tab page: your shortcuts over an animated background that I like.

Starp is a Manifest V3 extension written in plain HTML, CSS and JavaScript, with no runtime dependencies and no build step.

This repo is almost fully vibecoded and I change the UI quite frequently I recommend forking it and tell your agent what you want.

The rest of the README is fully vibe coded

## Features

- **Tiles and favorites**: group shortcuts into named tiles, keep the most used ones in a favorites row, and reorder them by drag and drop.
- **Automatic icons**: shortcuts are matched to [Dashboard Icons](https://dashboardicons.com), with the site's favicon as a fallback. You can also pick an icon by name.
- **Search bar**: Google, YouTube or Wallhaven.
- **Animated backgrounds**: Space, Orbs, Circuit, Waves, Blocks, Donuts, Desert and Metal (dark or light), in a choice of color palettes, including eight inspired by Studio Ghibli films. Use your own image instead, or shuffle the scene on every new tab.
- **Appearance**: dark, light, mist, palette (colored like the background) and auto themes, and adjustable sizes, corner roundness, transparency and blur.
- **Sync**: shortcuts and settings follow your Chrome profile. A custom background image stays on the device.

## Install

1. Clone this repository or download it as a ZIP and extract it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the project folder.
4. Open a new tab.

## Keyboard shortcuts

On Windows and Linux, use Ctrl instead of ⌘.

| Key      | Action                         |
| -------- | ------------------------------ |
| `/`      | Focus the search bar           |
| `Enter`  | Search in this tab             |
| `⌘Enter` | Search in a new tab            |
| `⌘G`     | Switch to Google               |
| `⌘Y`     | Switch to YouTube              |
| `Esc`    | Clear and leave the search bar |

## Development

You need [Node.js](https://nodejs.org), [pnpm](https://pnpm.io) and Chrome.

```bash
pnpm install
pnpm dev
```

`pnpm dev` opens the extension in a throwaway Chrome profile with example shortcuts, separate from your own profile. Add `--reset` to wipe that profile or `--empty` to start without shortcuts. If Chrome isn't found, set `CHROME_PATH` to its binary.

Reload the tab to see page changes. After editing `manifest.json` or `background.js`, reload the extension.

| Command         | What it does                        |
| --------------- | ----------------------------------- |
| `pnpm check`    | Lint and check formatting           |
| `pnpm fmt`      | Format the code                     |
| `pnpm lint:fix` | Apply lint fixes                    |
| `pnpm icons`    | Update the index of Dashboard Icons |

See [CLAUDE.md](CLAUDE.md) for the architecture and for how to add settings and background scenes.
