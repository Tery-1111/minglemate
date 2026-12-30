# Brand assets — Emerald Ink identity

This directory holds the production MingleMate brand files. `BrandLogo`
and the document metadata in `index.html` / `public/manifest.json` point
here. `BRAND_ASSETS_READY` in `src/components/BrandLogo.jsx` is `true`.

## Files

| File | Used by | Spec |
|---|---|---|
| `minglemate_mark.svg` | `BrandLogo variant="mark"` — nav header slot, questionnaire headers, settings/profile watermarks; favicon + manifest | Vector Fraunces 600 "M", square viewBox, transparent background |
| `minglemate_mark_180.png` | apple-touch-icon | 180×180 PNG |
| `minglemate_mark_192.png` / `minglemate_mark_512.png` | manifest maskable icons | 192×192 / 512×512 PNG |
| `minglemate_logo_lockup.webp` | `BrandLogo variant="lockup"` — auth header | Horizontal wordmark + mark, ≤ 100 KB |
| `minglemate_logo_3d.webp` | `BrandLogo variant="3d"` — `/celebration` hero | Transparent background, ≤ 150 KB |

## Wired touchpoints

- `src/components/BottomNav.jsx` — desktop-only compact header slot (`.brand-header`, ≥768px)
- `src/pages/Login.jsx` — auth form branding header (`brand-logo--auth`)
- `src/pages/Section1.jsx` / `Section2.jsx` — questionnaire header marks
- `src/pages/MatchCelebration.jsx` — 3D hero above the heart (`brand-logo--hero`)
- `src/pages/Settings.jsx` / `Profile.jsx` — footer watermarks (`brand-logo--watermark`)

The in-app empty-state mark remains the typographic `.brand-roundel`.
