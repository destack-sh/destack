# @platform/universe

The universe Destack operates: its organization and regions, deployed on servers or this computer, and seeded as its operator.

## Overview

`@platform/universe` defines the universe that Destack operates.
You serve it on loopback for development, manage the infrastructure of production, and seed the home of the platform.

1. **Platform**: declare the operating organization in `PLATFORM` and the regions in `REGIONS`.
2. **Seed**: set up the platform's homes as its operator, with ordinary calls.
3. **Deployments**: read the addresses and the mail of one universe with `Deployment`.
4. **Roots**: plan and apply each OpenTofu root with encrypted remote state.
5. **Custody**: find the encrypted root keys of a universe in `custody/`.
6. **Local universes**: serve a local universe at `destack.localhost`.

[RUNBOOK.md](RUNBOOK.md) lists the commands for each task.

```sh
just local universe
```

## Reference

### Platform

`PLATFORM` declares the organization that operates the universe, and the apps every space installs.
`PLATFORM.reserved` lists the handles no account may take.

| Field           | What it holds                                                                            |
| --------------- | ---------------------------------------------------------------------------------------- |
| `name`          | the display name, `"Destack"`                                                            |
| `handle`        | the organization's handle, `"destack"`                                                   |
| `regionId`      | the region its own data lives in, `"eu"`                                                 |
| `publishers`    | the handles that publish the platform's packages                                         |
| `clients`       | the release workflow, which publishes through GitHub's OIDC tokens                       |
| `reserved`      | platform nouns, staff roles, sign-in words, special-use names and npm scopes             |
| `installations` | the forge and observability of the distribution, Home, and the apps every space installs |

`REGIONS` lists the regions people choose for their data, each with one managed machine.

| Field       | What it holds                                               |
| ----------- | ----------------------------------------------------------- |
| `code`      | the code people choose, such as `eu`                        |
| `name`      | the display name                                            |
| `countries` | the countries offered it first, in ISO 3166-1 alpha-2 codes |
| `machine`   | the identifier and name of the managed machine serving it   |

### Seed

The platform's homes are set up with the same calls a person makes, in two steps.
Each step changes nothing when it runs again.

1. **Publish**: `publish` releases the platform to the forge every home installs at its creation; on Cloudflare the release workflow publishes.
2. **Seed**: `seed` installs finance and the site, routes the universe's domains, and sells `PLANS`, whose features need the published releases.

The universe accredits the publishing accounts itself.
A fresh local universe runs both as its operator.

```sh
just local reset --universe scratch
```

### Deployments

A `Deployment` is one universe: its addresses, its mail and its organization.

| Deployment              | Address                                                 |
| ----------------------- | ------------------------------------------------------- |
| `Deployment.cloudflare` | `https://destack.app`                                   |
| `Deployment.local`      | `http://destack.localhost`, on the port of the universe |

### Roots

A root is `access`, `global`, `universe` or `region`, and `diff` shows its planned changes.

```sh
bun run diff production universe
```

### Custody

`custody/<universe>.json` contains the root keys of a universe and its managed machines, encrypted with KMS.
Reading one fails if a key is missing, or if it was encrypted with another KMS key.

| Key         | What it encrypts or proves                 |
| ----------- | ------------------------------------------ |
| `rootKey`   | the root keys of the universe or a machine |
| `key`       | the private key of a machine               |
| `publicKey` | the identity of a machine                  |

### Local universes

`local` serves a local universe, its managed machines and this computer's machine on Bun.

```sh
just local universe
just local reset --universe scratch
```

`local check` uses a packed distribution as a new person at a running local universe.
It signs in, restarts the machine, then publishes an app and calls its server.

```sh
bun run local check <archive> <toolchain> --universe scratch
```
