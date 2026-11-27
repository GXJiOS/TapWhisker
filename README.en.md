# TapWhisker

[中文](README.md)

TapWhisker is a transparent desktop pet that keeps you company while you type and use the mouse.
Besides the original 2D cat it can import `.kurocat` skins exported from the
[KuroCat Skin Workshop](https://github.com/chanke17/KuroCat-Workshop) and draw them in a 2.5D style.

> Status: in development (0.1.0). Only tested on macOS so far; the Windows, Linux and Android code
> is kept from upstream and is not verified on this branch.

## Features

- **Two styles**: 2D vector cat and the 2.5D workshop-skin cat. Switch any time; the last choice
  is restored on restart.
- **Workshop skins**: right-click the pet → Looks → "Skins" → Import a `.kurocat` file (skins,
  keyboards and accessories share one card; the buttons at its top switch the list).
  Files are checked before saving (at most 2 MB, format version 1–2, required fields); importing the
  same file again keeps a single copy, and a failed import says why and leaves the current skin as is. Press and hold an imported skin for about 0.6 s
  until it asks "Delete?", then click it to delete; deleting the skin in use switches back to the
  regular cat.
- **Keyboard themes**: Looks → "Keyboards" offers Classic Milk, Midnight Hacker and Retro Cream,
  or imports a `.kurokb` theme file (downloadable from the Skin Workshop's keyboard plaza). The
  keyboard and mouse of both the 2D and the 2.5D cat take the colors. Imported themes are deleted the same way (press and hold).
- **Workshop plaza**: "Plaza…" in the menu opens the skins, keyboards and accessories of the
  KuroCat Skin Workshop plaza (workshop.kurocat.cc). Preview an item, then "Download and use /
  wear" it, or "Download all" of a tab. Items are downloaded only when you click, and show their
  author and origin; downloaded items are checked for updates at most once a day, and a newer
  version replaces the old one and stays selected.
- **Accessories**: plaza accessories are worn on 2.5D workshop skins, several at a time (up to 8
  together with the skin's own stickers), and stay on when you switch skins; click one under
  Looks → "Accessories" to wear or take it off, and press and hold it to delete it.
- **Keyboard & mouse reactions**: global input makes the cat type, click the mouse and follow the
  cursor; petting makes it purr, and it bounces when you pick it up and drop it.
- **Tail & hind-leg keys**: choose in the menu which keys the tail presses and which the hind legs
  press (defaults: hind legs on Space; tail on Enter, Backspace, Esc); all other keys use the front
  paws. The rule is the same for both styles; the hind leg on the side of the picture where the
  key is drawn presses it, so the legs never cross.
- **Password privacy**: while a password field has focus, no key content is shown or highlighted.
- **MCP & AI status**: built-in MCP server (`127.0.0.1:27420`) and task-status bubbles for AI
  clients such as Codex.
- **OBS transparent source**: the 2D cat can be shown as an OBS browser source (not yet
  for workshop skins).

## Build & run

Requires Node.js, Rust and the Xcode command line tools on macOS.

```bash
npm ci
npm run build          # type check + frontend bundle
npm run tauri:dev      # run in development mode
cd src-tauri && cargo test   # backend tests
```

On first run allow TapWhisker (in development mode: the terminal that launched it) under
System Settings → Privacy & Security → Input Monitoring and Accessibility so the cat can react to
global keyboard and mouse input.

Settings and imported skins, keyboard themes and accessories live in
`~/Library/Application Support/tapwhisker/`. The plaza window and the update check read public
files from workshop.kurocat.cc and send no personal data.

## Known limitations

- In 2.5D workshop mode there are no AI status animations, no edge peeking, no 108-key keyboard and
  no OBS output yet.
- The workshop's bitmap styles `damiao`, `naimi` and `beagle` are drawn with the standard vector
  style (their bitmaps are not bundled).
- No release feed of its own yet, so there is no update check.

## Sources & licences

TapWhisker builds on these MIT-licensed projects and keeps their copyright and licence texts:

| Project | Used for | Licence file |
|---|---|---|
| [qianyiai/KuroCat](https://github.com/qianyiai/KuroCat) (v5.1.3) | Host app: pet, 2D rendering, input, MCP, OBS | `LICENSE` |
| [chanke17/KuroCat-Workshop](https://github.com/chanke17/KuroCat-Workshop) | `.kurocat` validation and the 2.5D canvas renderer | `src/workshop/LICENSE` |
| [chanke17/KuroCat](https://github.com/chanke17/KuroCat) | Skin format specification and sample | see `src/workshop/SOURCES.md` |

Imported upstream files, their commits and the changes made here are recorded in
`src/workshop/SOURCES.md`.
