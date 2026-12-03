# @platform/stack

Declare the platform Destack operates: its organization, its regions, and the stacks its spaces follow.

## Overview

`@platform/stack` is the platform's declarations: the operating organization, the regions, and the stacks every space follows.

1. **Organization**: read the organization that operates the platform from `PLATFORM`.
2. **Regions**: offer people the jurisdictions in `REGIONS`, each with its countries and managed machine.
3. **Stacks**: give each space its installations with `PLATFORM_STACK`, `HOME_STACK` or `SPACE_STACK`.

Read the regions and the managed machine serving each:

```ts
import { REGIONS } from "@platform/stack";

// map each region's code to the name of its managed machine
export const machines = Object.fromEntries(
    REGIONS.map((region) => [region.code, region.machine.name]),
);
```

## Reference

### Organization

`PLATFORM` declares the organization that operates the universe.

```ts
import { PLATFORM } from "@platform/stack";

// refuse a handle the platform keeps
export const isReserved = (handle: string) =>
    (PLATFORM.reserved as readonly string[]).includes(handle);
```

`PLATFORM.reserved` lists the handles no account may take.

| Field        | What it holds                                                                |
| ------------ | ---------------------------------------------------------------------------- |
| `name`       | the display name, `"Destack"`                                                |
| `handle`     | the organization's handle, `"destack"`                                       |
| `regionId`   | the region its own data lives in, `"eu"`                                     |
| `publishers` | the handles that publish the platform's packages                             |
| `clients`    | the release workflow, which publishes through GitHub's OIDC tokens           |
| `reserved`   | platform nouns, staff roles, sign-in words, special-use names and npm scopes |

### Regions

`REGIONS` lists the jurisdictions people choose for their data.

```ts
import { REGIONS } from "@platform/stack";

// offer a person in Austria their regions first
export const offered = REGIONS.filter((region) => region.countries.includes("AT"));
```

Each region has one managed machine.

| Field          | What it holds                                                  |
| -------------- | -------------------------------------------------------------- |
| `code`         | the code people choose, such as `eu`                           |
| `name`         | the display name                                               |
| `jurisdiction` | the jurisdiction that keeps its objects and files              |
| `countries`    | the countries offered it first, in ISO 3166-1 alpha-2 codes    |
| `location`     | the Durable Object location hint near its data, such as `weur` |
| `machine`      | the identifier and name of the managed machine serving it      |

### Stacks

`PLATFORM_STACK`, `HOME_STACK` and `SPACE_STACK` declare the installations a space starts with.
Home is the front of each.

| Stack            | The spaces it serves | What it installs beside Home                                     |
| ---------------- | -------------------- | ---------------------------------------------------------------- |
| `PLATFORM_STACK` | the platform's home  | everything in `HOME_STACK`, with finance, Stripe and the site    |
| `HOME_STACK`     | every account's home | vault, connections, forge, message, inbox, social, observability |
| `SPACE_STACK`    | every other space    | vault, social, message, inbox, observability                     |
