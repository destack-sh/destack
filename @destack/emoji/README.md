# @destack/emoji

Localized emoji catalog data for pickers.

## Overview

`@destack/emoji` ships compact, localized emoji catalogs keyed by language tag so pickers can fetch one locale on demand without bundling emoji data into UI packages.

```ts
import { EMOJI_LOCALES } from "@destack/emoji";

// resolve the URL of the English emoji catalog
const url = EMOJI_LOCALES["en"];
```

## Reference

`EMOJI_LOCALES` maps each supported BCP 47 language tag to the asset `URL` of its compact emoji JSON catalog.

- `EMOJI_LOCALES`: map from BCP 47 language tag to the catalog JSON asset URL.
