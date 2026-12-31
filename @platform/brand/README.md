# @platform/brand

Draw Destack's brand: its mark, wordmarks, app icons, favicons and social banners.

## Overview

`@platform/brand` is Destack's brand assets: SVG drawings, and the rasters rendered from them.
The mark itself lives in `@destack/theme`, which published packages depend on.

1. **Assets**: resolve a wordmark, an app icon, a favicon or a social banner by its path.
2. **Generation**: draw every asset from the mark and the colors of the theme.

For example, this is how you resolve the local universe's rounded icon.

```ts
export const icon = import.meta.resolve("@platform/brand/icon/icon-local-rounded.svg");
```

## Reference

### Assets

Each directory is an export, and holds one kind of asset.

```ts
// resolve the dark wordmark and the Open Graph banner
export const wordmark = import.meta.resolve("@platform/brand/wordmark/wordmark-dark.svg");
export const banner = import.meta.resolve("@platform/brand/banner/og.png");
```

Every asset has an SVG drawing, and most have rasters beside it.
The planet's night side has fine pixels from 128 pixels, larger ones from 64, and is plain below.

| Directory   | What it holds                                                       |
| ----------- | ------------------------------------------------------------------- |
| `wordmark/` | the name in Destack's type, light and dark                          |
| `icon/`     | the app icon per channel, square and rounded, and the macOS `.icns` |
| `favicon/`  | the favicon, and its 16, 32 and 48 pixel rasters                    |
| `banner/`   | the social banners for GitHub, LinkedIn, X and Open Graph           |

### Generation

`generate` draws the icons, favicons and banners, and copies them to the desktop, the company page and the site.
It needs `rsvg-convert`, and `iconutil` of macOS.

```sh
bun run generate
```
