# One Concept brand assets

## One Focus

The One Focus mark turns the product promise into one visual idea: a sculpted
**1** for one small concept at a time, paired with a warm discovery orb for the
moment understanding clicks. The indigo field continues One Concept's existing
calm, focused product palette; the orb provides a small human spark without
making the learning app feel playful or noisy.

`one-focus-master.svg` is the canonical source. The launch, favicon, review
site, and email files are raster exports of it or of its transparent adaptive
foreground. Keep the symbol readable at small sizes: do not add text, squeeze
the mark, recolor the numeral, or place the app tile on another rounded tile.
The complete dimensions and replacement audit are in
[ASSET_INVENTORY.md](ASSET_INVENTORY.md); ownership and licensing boundaries
are recorded in [OWNERSHIP.md](OWNERSHIP.md).

## Usage

| Surface | Asset | Notes |
| --- | --- | --- |
| iOS and general app icon | `mobile/assets/icon.png` | Full 1024px One Focus tile. |
| Android adaptive icon | `mobile/assets/android-icon-*.png` | System masks the solid indigo background and transparent foreground. |
| Splash and web favicon | `mobile/assets/splash-icon.png`, `mobile/assets/favicon.png` | Full tile; splash retains generous surrounding space. |
| Review site and Auth email | `admin/public/one-concept-icon.png` | Public stable URL used by the email templates. |
| Review-site install prompt | `admin/public/icon-192.png`, `admin/public/icon-512.png` | Standard manifest exports. |
| Social sharing | `admin/public/one-concept-social.png` | Open Graph preview derived from `one-focus-social-card.svg`. |

The supporting wordmark uses the app's existing Space Grotesk typeface in UI
and email-safe system sans serif in email. Use “One Concept” as live text next
to the mark so it remains accessible when images are blocked.

## Provenance

The paths, gradients, and composition in this directory were created for One
Concept in 2026. They do not include stock art, third-party icon geometry, or
an AI-generated image. The assets are copyright Coding Moves; this repository
does not grant a trademark licence or claim trademark registration. Space
Grotesk remains governed by its own included font licence where the product
uses it.

## Release note

Changing `mobile/assets` changes native branding. Expo SDK 57 bundles icons
into a native build, so ship these exports in the next Android/iOS build; an
OTA update alone cannot replace an installed launcher icon.
