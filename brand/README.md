# Delta-QA brand

The Delta-QA logos and brand colours. This folder is **identical in every Delta-QA
repository** — `delta-qa`, `delta-qa-landing` and `delta-qa-vision` — at the same path,
`brand/`.

**Do not edit it here.** Its source is `delta-qa-landing/brand/`. Change the files there,
then run, from `delta-qa-landing`:

```sh
npm run brand:sync    # copies brand/ to the three repositories and updates every file built from it
npm run brand:check   # reports what differs, changes nothing
```

## Files

Only the SVG files and `brand.css` are edited by hand. The PNG files are rendered from the
SVG files by `npm run brand:sync` (it needs `rsvg-convert`: `brew install librsvg`), so a logo
or a colour changes in one place.

| File | What it is |
|---|---|
| `brand.css` | The brand colours and typefaces, as CSS custom properties (`--brand-*`) |
| `stylelint.json` | The colour rules every application's stylelint extends: no hex, `rgb()`, `hsl()` or named colour outside its token files |
| `logo/logomark-<variant>.svg` | The symbol alone, on a square canvas: favicons, app icons |
| `logo/combination-mark-<variant>.svg` | The symbol and the “Delta-QA” name (Manrope ExtraBold), cropped to the mark: headers, documents |
| `logo-animation.js`, `logo-animation.css` | The logo reveal of the guidelines (Record · Replay · Verify, ~11 s): `DeltaQaLogoAnimation.mount(element).play()`, after `brand.css`. The application's loading screen uses them |
| `logo-animation.html` | The same animation on a page, for presentations: open it in a browser; `?loop` replays it |
| `og-image.svg` | The image shown when a page is shared (1200 × 630), drawn from the combination mark on Encre Nuit |
| `logo/logomark-primary-512.png` | Rendered: the symbol, 512 × 512 (structured data, directories) |
| `logo/logomark-primary-180.png` | Rendered: the symbol, 180 × 180 (Apple touch icon) |
| `logo/combination-mark-on-light-440.png` | Rendered: the symbol and the name on a light background, 440 px wide (e-mails) |
| `og-image.png` | Rendered from `og-image.svg` |

Variants: the symbol is `primary` (flat magenta `#AD1457`, no gradient since 2026-12-18), `white` or `black`. The combination mark is
`on-dark` (“Delta-” in ink, “QA” in magenta), `on-light` (“Delta-” in Encre Nuit, “QA” in
magenta), `white` or `black`.

## Colours

The brand guidelines v2 (December 2026): **Encre Nuit** backgrounds and the **Magenta Diff**
signal colour. `brand.css` lists every token with its use: the magenta scale, the Encre Nuit
scale (900 the canvas, 800 the cards, 700 the sections, 600 the borders), the text colours on
Encre Nuit and the three statuses (pass, fail, pending). Red is kept for failures; magenta
guides the action and marks a difference.

Magenta text on Encre Nuit uses `--brand-primary-text` (#F06292): `--brand-primary` reaches
only 2.4:1 there, under WCAG AA. Magenta behind white text uses `--brand-primary` (7:1).

Fine-line art direction (2026-12-18): flat colours only, no gradient, blur, glow or shadow, the logo
included. Drawings use the ink of the theme; magenta marks only an action or a difference. A
difference drawn on Encre Nuit takes `--brand-primary-text` (#F06292), on a light background
`--brand-primary` (#AD1457).

Typefaces: **Manrope** for titles, **DM Sans** for text.

An application loads `brand/brand.css` and maps its theme onto these tokens. Text-safe
variants (a darker indigo for text on white, for instance) belong to the application's
theme, not to this folder.

## Rules

- The logo is used from these files, never redrawn.
- A colour written in an SVG file of this folder is a colour of `brand.css` (or the charter's
  pure black): `npm run brand:check` refuses any other.
- A file built from this folder (favicon, e-mail logo…) is never edited where it is copied:
  `npm run brand:sync` overwrites it.
