# @platform/universe

The universe Destack operates: its organization and regions, deployed on Cloudflare or this computer, and seeded as its operator.

## Overview

`@platform/universe` defines the universe Destack operates, deploys it, and seeds its home.
It runs production on Cloudflare, or a local universe on loopback.

1. **Platform**: declare the operating organization in `PLATFORM` and the regions in `REGIONS`.
2. **Deployments**: deploy the platform for one universe, on Cloudflare or locally.
3. **Seed**: set up the platform's home as its operator, with ordinary calls.
4. **Roots**: plan and apply each OpenTofu root with encrypted remote state.
5. **Custody**: keep each Worker's root keys encrypted under an AWS KMS key.
6. **Local universes**: serve a local universe at `destack.localhost`.

For example, this is how you review, deploy, publish and seed production, or serve a local universe.

```sh
bun run diff production universe
bun run deploy production
bun run src/main.ts platform publish production
bun run src/main.ts platform seed production
just local serve
```

## Reference

### Platform

`PLATFORM` declares the organization that operates the universe, and the Home every space installs.
`PLATFORM.reserved` lists the handles no account may take.

| Field        | What it holds                                                                |
| ------------ | ---------------------------------------------------------------------------- |
| `name`       | the display name, `"Destack"`                                                |
| `handle`     | the organization's handle, `"destack"`                                       |
| `regionId`   | the region its own data lives in, `"eu"`                                     |
| `publishers` | the handles that publish the platform's packages                             |
| `clients`    | the release workflow, which publishes through GitHub's OIDC tokens           |
| `reserved`   | platform nouns, staff roles, sign-in words, special-use names and npm scopes |
| `home`       | the Home every space installs, following its latest release                  |

`REGIONS` lists the jurisdictions people choose for their data, each with one managed machine.

| Field          | What it holds                                                  |
| -------------- | -------------------------------------------------------------- |
| `code`         | the code people choose, such as `eu`                           |
| `name`         | the display name                                               |
| `jurisdiction` | the jurisdiction that keeps its objects and files              |
| `countries`    | the countries offered it first, in ISO 3166-1 alpha-2 codes    |
| `location`     | the Durable Object location hint near its data, such as `weur` |
| `machine`      | the identifier and name of the managed machine serving it      |

### Seed

`seed` signs in as the operator and sets up the platform's home with the same calls a person makes.
It finds Home, installs finance, the site and the forge, routes the universe's domains, writes the payment settings, and opens the Stripe seller and plans.

### Deployments

`deploy` applies a Cloudflare deployment's roots and releases its Workers.
[RUNBOOK.md](RUNBOOK.md) covers the roots, the Workers, key custody and the local universe.

```sh
bun run deploy production
```

### Roots

A root is `access`, `global`, `universe` or `region`, and `diff` shows its planned changes.

```sh
bun run diff production universe
```

### Custody

`custody seal` encrypts the root keys a universe's record lacks under KMS, in `custody/<universe>.json`.

```sh
bun run custody seal production
```

### Local universes

`local` serves a local universe, its managed machines and this computer's machine, on Bun or workerd.

```sh
just local serve
just local reset
```
