# @platform/deployment

Deploy the platform Destack operates: its universe and managed machines on Cloudflare, or the local universe on this computer.

## Overview

`@platform/deployment` deploys the platform for one universe, production on Cloudflare or a local one on loopback.

1. **Deployments**: deploy the platform for one universe, on Cloudflare or locally.
2. **Roots**: plan and apply each OpenTofu root with encrypted remote state.
3. **Custody**: keep each Worker's root keys encrypted under an AWS KMS key.
4. **Local universes**: serve a local universe at `destack.localhost`.

For example, this is how you review, deploy and publish production, or serve a local universe.

```sh
bun run diff production universe
bun run deploy production
bun run src/main.ts platform publish production
just local serve
```

## Reference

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
