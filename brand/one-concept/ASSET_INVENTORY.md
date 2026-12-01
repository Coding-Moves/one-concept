# One Focus asset inventory

All items below derive from `one-focus-master.svg` or its documented transparent
adaptive/monochrome source. The canonical source and source variants are kept
in this directory; generated raster files are committed because Expo, email,
and browser metadata require concrete PNG/ICO files.

| File | Format / dimensions | Surface |
| --- | --- | --- |
| `one-focus-master.svg` | SVG, 1024 × 1024 | Master, full app tile |
| `one-focus-adaptive-foreground.svg` | SVG, 512 × 512 transparent | Android adaptive foreground source |
| `one-focus-monochrome.svg` | SVG, 512 × 512 transparent | Android themed-icon source |
| `one-focus-lockup-on-light.svg` | SVG, 1600 × 512 transparent | Wordmark for light backgrounds |
| `one-focus-lockup-on-dark.svg` | SVG, 1600 × 512 transparent | Wordmark for dark backgrounds |
| `one-focus-social-card.svg` | SVG, 1200 × 630 | Social-preview source |
| `one-focus-play-store-512.png` | PNG, 512 × 512 | Play Console listing upload |
| `mobile/assets/icon.png` | PNG, 1024 × 1024 | Expo iOS/general launcher icon |
| `mobile/assets/android-icon-foreground.png` | PNG, 512 × 512 transparent | Android adaptive foreground |
| `mobile/assets/android-icon-background.png` | PNG, 512 × 512 | Android adaptive background |
| `mobile/assets/android-icon-monochrome.png` | PNG, 512 × 512 transparent | Android 13+ themed icon |
| `mobile/assets/splash-icon.png` | PNG, 1024 × 1024 | Expo splash plugin |
| `mobile/assets/favicon.png` | PNG, 48 × 48 | Expo web favicon |
| `admin/public/one-concept-icon.png` | PNG, 1024 × 1024 | Review UI and public Auth-email image |
| `admin/public/favicon.ico` | ICO, 16/32/48 | Browser favicon |
| `admin/public/favicon.png` | PNG, 48 × 48 | Browser favicon fallback |
| `admin/public/apple-touch-icon.png` | PNG, 180 × 180 | Apple touch icon |
| `admin/public/icon-192.png` | PNG, 192 × 192 | Web manifest |
| `admin/public/icon-512.png` | PNG, 512 × 512 | Web manifest |
| `admin/public/one-concept-social.png` | PNG, 1200 × 630 | Open Graph / social preview |

## Replacement audit

No default Expo or placeholder artwork is shipped under `mobile/assets/` after
this change. Repository-wide searches found no other product-facing Expo image
or old product-logo asset. Framework/package references to Expo are retained:
they describe development dependencies and push delivery, not One Concept
branding. The server-rendered confirmation, recovery, privacy, and public
profile pages use the stable review-site `one-concept-icon.png` URL, so they
receive the same mark on deployment without changing their existing flows.
