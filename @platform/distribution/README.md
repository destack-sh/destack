# @platform/distribution

Ship Destack: build, sign and publish the desktop, the CLI and the machine as one distribution, with the first-party releases it bundles.

## Overview

`@platform/distribution` is Destack's release pipeline: distributions per target, a TUF update feed, and the first-party releases the platform publishes.

1. **Builds**: build the desktop, the CLI and the machine for one target, and pack them as an archive and an installer.
2. **Profiles**: give a build its identity with a `Profile`, `release` or `local`.
3. **Releases**: release main, and ship the checkout's first-party releases as a `PlatformBuild`.
4. **Feed**: publish to the TUF feed at `download.destack.sh`, whose root two of three YubiKeys sign.

For example, this is how you build and pack a distribution, and release main.

```sh
bun run build
bun run pack
bun run release
```

## Reference

### Builds

`build` builds the distribution for this computer's target, `pack` packs its archives and installers, and `installer` builds an installer alone.

```sh
bun run build
bun run pack
bun run installer
```

### Profiles

`Profile` gives a build its identity and the universe it signs in at by default.

```ts
import { Profile } from "@destack/update/release";

// read the release's title and the local build's command
export const title = new Profile("release").title;
export const command = new Profile("local").command;
```

### Releases

The release workflow releases main once a day as the month's next `vYYYY.M.N`, and `release` starts it at once.
[RUNBOOK.md](RUNBOOK.md) covers publication, keys and their custody, and the Apple setup.

```sh
bun run release
```

`compare` compares what the checkout's programs store with the last release, and refuses a stored value the checkout cannot read without a conversion.
It then lets the last release store a space with some objects, starts the checkout on it, and refuses a missing object.

```sh
bun run compare
```

### Feed

`sign` signs the targets' releases, archives and installers, and `publish` uploads them to the TUF feed.
`refresh` renews the feed's freshness or targets roles, and `update expiry` fails once one nears expiry.

```sh
bun run sign
bun run publish
bun run refresh
```

The `install` script installs the Linux archive, and the macOS DMG's app registers the CLI and the machine on first launch.

```sh
curl -fsSL https://download.destack.sh/install | sh
```

## Comparison

### GitHub Releases

Each release is tagged and recorded as a GitHub Release, attested with build provenance.

| GitHub Releases | `@platform/distribution` | Difference                                                        |
| --------------- | ------------------------ | ----------------------------------------------------------------- |
| release assets  | the TUF feed             | One release ships every program, each file stored once by digest. |
| signed tags     | the feed's root          | Signed by two of three YubiKeys, its online keys renewed daily.   |
