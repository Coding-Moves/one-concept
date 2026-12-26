# One Concept brand assets

## Open Book

Two pages stand open, and the space between them is a **1**: read one concept,
every day. The mark is flat, has no gradient or shadow, and works in one colour.

`open-book-master.svg` is the canonical source. Every PNG and ICO is an export
of it or of one of its variants. The full list is in
[ASSET_INVENTORY.md](ASSET_INVENTORY.md); ownership and licensing notes are in
[OWNERSHIP.md](OWNERSHIP.md).

## Colours

All values already exist in `mobile/src/theme/index.ts`.

| Use | Value |
| --- | --- |
| Logo field, splash, adaptive icon background | `#3730A3` (`brand.background`) |
| Left page on the logo field | `#FFFFFF` |
| Right page on the logo field | `#C7D2FE` |
| Left page and name on a light background | `#1E1B4B` |
| Right page on a light background | `#5558DB` (`primary`) |

The app and site UI keep `#5558DB` as their primary colour.

## Rules

- Keep the gap between the pages open. That gap is the 1.
- Do not add gradients, shadows, outlines or text inside the icon.
- Do not recolour one page alone, stretch the mark, or tilt it.
- Leave clear space of at least one page width around the mark.
- At 16px use `open-book-favicon-16.svg`, which is drawn on the pixel grid.

The name is set in Space Grotesk Bold, the app's own heading font. The lockups
contain outlines, so no font is needed to open them. In UI, keep "One Concept"
as live text beside the mark so it stays accessible.

## Launch animation

`mobile/src/components/LaunchAnimation.tsx` plays once per cold start: the book
closes, opens to show the 1, the name appears, and the app fades in. It takes
about 1.7 seconds and the app loads underneath it. With reduced motion turned
on, it only fades. Its 180dp mark must match `imageWidth` for
`expo-splash-screen` in `mobile/app.config.js`, or the logo will jump.

## Release note

Launcher icon, splash and notification icon are native. They need a new
Android/iOS build with a new `runtimeVersion`; an OTA update cannot change them.
See `mobile/DEPLOYMENT.md`.
