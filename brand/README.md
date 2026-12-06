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
| `brand.css` | The brand colours, as CSS custom properties (`--brand-primary`…) |
| `logo/logomark-<colour>.svg` | The symbol alone, on a square canvas: favicons, app icons |
| `logo/combination-mark-<colour>.svg` | The symbol and the “Delta-QA” name, cropped to the mark: headers, documents |
| `stylelint.json` | The colour rules every application's stylelint extends: no hex, `rgb()`, `hsl()` or named colour outside its token files |
| `og-image.svg` | The image shown when a page is shared (1200 × 630), drawn from the white combination mark |
| `logo/logomark-primary-512.png` | Rendered: the symbol, 512 × 512 (structured data, directories) |
| `logo/logomark-primary-180.png` | Rendered: the symbol, 180 × 180 (Apple touch icon) |
| `logo/combination-mark-primary-440.png` | Rendered: the symbol and the name, 440 px wide (e-mails) |
| `og-image.png` | Rendered from `og-image.svg` |

Each logo exists in four colours: `primary` (indigo), `secondary` (amber), `black`, `white`.

## Colours

| Token | Value | Use |
|---|---|---|
| `--brand-primary` | `#6366F1` | Indigo: the logo, the brand's main colour |
| `--brand-secondary` | `#F8AE17` | Amber |
| `--brand-black` | `#2D2D2D` | Text and dark UI |
| `--brand-white` | `#FFFFFF` | Background and inverted text |

An application loads `brand/brand.css` and maps its theme onto these tokens. Text-safe
variants (a darker indigo for text on white, for instance) belong to the application's
theme, not to this folder.

## Rules

- The logo is used from these files, never redrawn.
- A colour written in an SVG file of this folder is a colour of `brand.css` (or the charter's
  pure black): `npm run brand:check` refuses any other.
- A file built from this folder (favicon, e-mail logo…) is never edited where it is copied:
  `npm run brand:sync` overwrites it.
