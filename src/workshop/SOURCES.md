# Workshop renderer sources

TapWhisker draws imported `.kurocat` skins with the KuroCat-Workshop canvas renderer.
The files below come from upstream MIT-licensed projects; their copyright notice and
licence text are in `LICENSE` next to this file.

| Local file | Upstream repository | Commit | Upstream path | Use |
|---|---|---|---|---|
| `src/workshop/spec.js` | [chanke17/KuroCat-Workshop](https://github.com/chanke17/KuroCat-Workshop) | `de542f7770d944e215f4a261209f36e331a589a7` | `spec.js` | Unmodified copy (git blob `e69c3b9f0f1a895ee9f577f0a86e1bf6377532aa`) |
| `src/workshop/renderer.js` | chanke17/KuroCat-Workshop | `de542f7770d944e215f4a261209f36e331a589a7` | `renderer.js` | Upstream blob `48139b48c1a645f6e1b826da3be137fa6929ca76` plus `renderer-tapwhisker.patch` (patched blob `b59d3bc9c27274b2173779ebdf0dd27af50889c9`) |
| `src/workshop/photo-analyzer.js` | chanke17/KuroCat-Workshop | `de542f7770d944e215f4a261209f36e331a589a7` | `photo-analyzer.js` | Unmodified copy (git blob `a444815c1573cb17ad48b2d6704eb827197b31c4`) |
| `src/workshop/LICENSE` | chanke17/KuroCat-Workshop | `de542f7770d944e215f4a261209f36e331a589a7` | `LICENSE` | Unmodified copy (git blob `d559f373e907888d6a055f4b089d57b27f0861e3`) |
| `src/workshop/workshopEngine.ts` | chanke17/KuroCat-Workshop | `89418d9166f00f6ba0b61303636585e6dafcf4bc` | `plaza.js` (`tickPlayModal` and its pointer/key handlers) | Frame update ported to TypeScript and adapted to TapWhisker input events |
| `src/photoMain.ts` | chanke17/KuroCat-Workshop | `de542f7770d944e215f4a261209f36e331a589a7` | `app.js` (photo tab: `defaultPhotoCrop`, `cropFromFace`, nose gesture, drag and wheel framing) | Framing ported to TypeScript; options trimmed to coat colors, tabby, face and background |
| `src/keyboardTheme.ts`, `src-tauri/src/keyboard_themes.rs` | [chanke17/KuroCat](https://github.com/chanke17/KuroCat) | `ae090108910e7e8fa2bd99b48b7191d1bcdd56e0` | `shared/KeyboardSkinSpec.hpp` (blob `90f4c8ac79127d110ad4549601457eb0cee601fd`) | `.kurokb` v1 format, limits and default-color rules re-implemented; built-in palettes copied from `renderer.js` `KB_THEMES` |
| `src-tauri/src/testdata/curve-regions-demo.kurocat` | [chanke17/KuroCat](https://github.com/chanke17/KuroCat) | `735970daf4858c77116458d13934b33ab269bcdd` | `skins/samples/curve-regions-demo.kurocat` | Unmodified test fixture (git blob `23ebb8226d2283ccb8e024cab5d3a09779ab3284`), MIT © 2026 chanke17 |

Verify a copy with `git hash-object <local file>` against the blob id above. To move to a newer
upstream commit, copy the upstream `renderer.js`, then re-apply `renderer-tapwhisker.patch`
(`patch -p1 < src/workshop/renderer-tapwhisker.patch` from the repo root).

## TapWhisker patch to renderer.js

`renderer-tapwhisker.patch` makes two changes:

- `state.hindSide` (`'left' | 'right'`, default right): the reaching hind leg's hip, bend and
  outline side mirror for the left leg, and the seated hind paw on that side is hidden while it
  reaches. Upstream only draws a right hind leg.
- `drawScene` options `deskOnly` (keyboard and mouse only, at full opacity) and `hideDesk` (the cat
  only). The cat handover draws the desk in place and lifts the cat on its own layer; upstream
  fades the keyboard out while the cat is carried.

## Workshop plaza

`plaza.html` / `src/plazaMain.ts` read the plaza indexes at runtime
(`https://workshop.kurocat.cc/community/index.json`, `community-keyboards/index.json`,
`community-accessories/index.json`) and download an item only when the user clicks for it.
No plaza work is bundled with TapWhisker: plaza submissions are offered for display on the plaza
and free download, and each item shows its author and links back to the plaza. Stored items keep
their plaza slug and file URL (`content_store` `ItemSource`, limited to the plaza origin), which
`src/plazaUpdates.ts` uses to fetch newer versions.

`src/workshopAccessory.ts` `normalizeAccessoryPng` ports the sticker sizing of the workshop's
`decorations.js` (`processUploadedFile` and `trimTransparentCanvas`, commit
`de542f7770d944e215f4a261209f36e331a589a7`): a plaza accessory PNG is scaled to at most 220 px and
trimmed to its opaque pixels plus 4 px, the sticker size its plaza `scale` is tuned on.

## Photo-to-skin window

The feature is on hold: its menu entry (`btn-workshop-photo` in `menu.html`) is hidden, and the
window and code stay in the repository.

`photo.html` / `src/photoMain.ts` run the workshop's `photo-analyzer.js` on a photo or a drawing:
photos go through `analyzeCatPhoto` (color blocks fitted to the cat), drawings through
`buildOriginalDrawingSkin` (the drawing itself as head and body layers). The result passes
`sanitizeForExport` and the same checks as an imported `.kurocat` file before it is saved.
In photo mode, TapWhisker's shape sliders (build, head, cheeks, neck, ear size / tips / spacing,
tail thickness; the editor's `SHAPE_RANGES`) override the analyzer's `shape` values.
The workshop's vector mode for drawings, eyedroppers, editor hand-off and template download are
not included.

## Deviations from the workshop preview

- Render styles `damiao`, `naimi` and `beagle` need bitmaps from the workshop's
  `assets/special/`. Those bitmaps are not bundled, so such skins draw with the standard
  vector cat.
- Keys are pressed by front paw, tail or hind leg by TapWhisker's shared rule (`src/keyRouting.ts`:
  hind-leg list, then tail list, then paws); the plaza's "3 keys held → hind leg, 4 → tail" overflow
  is not used. The front paw on the hind leg's side lifts beside the face and waves while it reaches.
- Pick-up and release skip the renderer's translucent lift fade (`scruffDrag` below ~0.22, where
  only a faded lifted cat is drawn): the cat is lifted from 0.25, lands at once and bounces on a squash spring.
- The desktop pet has no plaza poses (`petHead` / `sleep` / `typing` demo buttons); poses
  come from real keyboard, mouse, drag and idle time.
