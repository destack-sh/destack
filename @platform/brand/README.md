# @platform/brand

Draw Destack's brand: its mark, wordmarks, app icons, favicons and social banners.

## Overview

`@platform/brand` is Destack's brand assets: SVG masters, and the rasters rendered from them.
The mark itself lives in `@destack/theme`, which published packages depend on.

1. **Assets**: resolve a wordmark, an app icon, a favicon or a social banner by its path.
2. **Rasters**: render the PNG rasters from the SVG masters.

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

Every asset has an SVG master, and most have rasters beside it.

| Directory   | What it holds                                                       |
| ----------- | ------------------------------------------------------------------- |
| `wordmark/` | the name in Destack's type, light and dark                          |
| `icon/`     | the app icon per channel, square and rounded, and the macOS `.icns` |
| `favicon/`  | the favicon, and its 16, 32 and 48 pixel rasters                    |
| `banner/`   | the social banners for GitHub, LinkedIn, X and Open Graph           |

### Rasters

`generate` renders every raster from its master.

```sh
bun run generate
```
