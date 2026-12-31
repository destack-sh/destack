# @destack/update

Update installed Destack distributions from a signed release feed.

## Overview

`@destack/update` is Destack's updater, like Sparkle over a signed feed of The Update Framework.
You update an installed distribution, downloading only the changed files, and publish its feed.

1. **Installs**: describe this computer's installation and the feed it follows with an `Install`.
2. **Updates**: check, download, stage and activate a newer release in an `Updater`.
3. **Releases**: identify a version for one target with a `Release`, and its files with a `Manifest`.
4. **Publishing**: sign and write the feed with `SigningKey`, `TrustedRoot` and `ReleaseRepository`.

For example, this is how you check for a newer release, stage it, and activate it.

```ts
import type { Install } from "@destack/update";

/** Update a distribution to the feed's newest release, when one is newer. */
export async function updateNow(install: Install) {
    // check the feed in a locked session
    await using updater = await install.open();
    const update = await updater.check();
    if (update === undefined) {
        return undefined;
    }

    // stage the release, then activate it
    const staged = await updater.stage(await update.download());

    return await updater.activate(staged);
}
```

## Reference

### Installs

`new Install(options)` describes an installation, and a device's `distribution` object shows its installed and staged versions.

```ts
import type { Install } from "@destack/update";

/** Read the installed release, and the one staged for activation. */
export async function versions(install: Install) {
    return { installed: await install.installed(), staged: await install.staged() };
}
```

`InstallOptions` gives the distribution's home, its feed and the running release.
A development build has no installed distribution, so its device refuses every update.

```ts excerpt src/distribution/distribution.ts
/** What a distribution is: its location, followed repository and running release. */
export interface InstallOptions {
    /** The home directory, which keeps the distribution files and their registration. */
    readonly home: string;
    /** The signed repository the releases come from. */
    readonly repository: URL;
    /** The root metadata the repository is trusted from. */
    readonly root: string;
    /** The release this executable runs. */
    readonly running: Release;
    /** This executable, inside the Mac application when one bundles it. */
    readonly executable: string;
    /** The directory Mac applications install into. */
    readonly applications: string;
    /** The profile installed, with its commands, application and identifier. */
    readonly profile: Profile;
    /** The clock, network, files and processes updates run on. */
    readonly environment: InstallEnvironment;
}
```

`Install.stage` checks, downloads and stages in one locked session.

```ts excerpt src/distribution/distribution.ts
/** This machine's installed Destack distribution. */
export class Install {
    /** Open a locked update session, refusing an installation that changed under it. */
    async open(isInstalling = false): Promise<Updater>;
    /** Download and stage the latest release when it is newer than the installed one. */
    async stage(options: DownloadOptions = {}): Promise<StagedRelease | undefined>;
    /** Read the installed release, the running one before the first activation. */
    async installed(): Promise<Release>;
    /** Read the release staged for activation, absent when none is. */
    async staged(): Promise<StagedRelease | undefined>;
    /** Record a verified application without changing its installer ownership. */
    async register(record: DistributionRecord): Promise<void>;
    /** Read how the distribution was installed, absent before installation. */
    async record(): Promise<DistributionRecord | undefined>;
    /** Register an installed application and link its command, returning its machine. */
    async link(
        record: DistributionRecord,
        options: {
            /** Whether to add the command to the user's shell and menus. */
            readonly isShell: boolean;
        },
    ): Promise<string | undefined>;
    /** Remove the profile's launcher from the user's shell and menus, keeping the files. */
    async unlink(options: { readonly isShell: boolean }): Promise<void>;
    /** Find the toolchain: the source workspace's, else the release's, checked out once. */
    async toolchain(resources?: string): Promise<Toolchain>;
}
```

### Updates

An `Updater` locks the installation until disposed, and `Update.download` reports the bytes received out of the signed total.

```ts
import type { Updater } from "@destack/update";

/** Download the newest release, logging its progress, and stage it. */
export async function stageWithProgress(updater: Updater, signal: AbortSignal) {
    // check for a newer release
    const update = await updater.check();
    if (update === undefined) {
        return undefined;
    }

    // download it with progress, then stage it
    const download = await update.download({
        signal,
        onProgress: ({ received, total }) => console.log(`${received} of ${total} bytes`),
    });

    return await updater.stage(download);
}
```

`destack self update` has the machine do this and prints how much arrived, and `--stage` stops after staging.

```sh
destack self update --stage
destack self update
```

The updater verifies every download against the feed before it stages it, and continues a failed one with the files that arrived.
Activation verifies the staged files again, and keeps the version before it.

```ts excerpt src/update/updater.ts
/** A locked update session for one installed Destack distribution. */
export class Updater implements AsyncDisposable {
    /** Check for a newer authenticated release, or a first installation. */
    check(): Promise<Update | undefined>;
    /** Verify and stage a downloaded distribution while the current release remains active. */
    stage(download: Download): Promise<StagedRelease>;
    /** Activate a staged distribution after callers have stopped affected processes. */
    async activate(staged: StagedRelease): Promise<InstalledRelease>;
    /** Read the installed distribution. */
    async current(): Promise<InstalledRelease | undefined>;
    /** Read a release prepared by an earlier update session. */
    async staged(): Promise<StagedRelease | undefined>;
}
```

`Update.download` copies the files the installation or a given source has, and fetches the rest.

```ts excerpt src/update/update.ts
/** An authenticated release selected during an update check. */
export class Update {
    /** Download and authenticate the release, copying what the installed or a given source has. */
    async download(options: DownloadOptions = {}): Promise<Download>;
}
```

### Releases

#### Release

A `Release` is `{ version, target }`, and `Release.target(platform, architecture)` reads a target from Node's names.

```ts
import { Release } from "@destack/update";

// read the target of macOS on Apple silicon, "aarch64-apple-darwin"
export const target = Release.target("darwin", "arm64");
```

`Release.compare` orders releases by version.

| Target                      | System                 |
| --------------------------- | ---------------------- |
| `aarch64-apple-darwin`      | macOS on Apple silicon |
| `x86_64-pc-windows-msvc`    | Windows                |
| `aarch64-unknown-linux-gnu` | Linux on ARM           |
| `x86_64-unknown-linux-gnu`  | Linux on x86           |

#### Manifest

A `Manifest` is a release's `files` by digest and its `links`, and `Manifest.checkout` copies the files it has locally and fetches the rest.

```json
{
    "files": [{ "path": "bin/destack", "digest": "9f2c…", "size": 81234176, "mode": 493 }],
    "links": [{ "path": "bin/dstk", "target": "destack" }]
}
```

### Publishing

`@destack/update/publish` writes the feed's TUF metadata, with one online key per role below the root.
`TrustedRoot.create` builds a root over the online keys, signed by two of three offline root keys.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { SigningKey, TrustedRoot } from "@destack/update/publish";

// generate three root keys and one key per online role
const environment = BunEnvironment.system;
const generate = () => SigningKey.generate("ed25519", environment.crypto);
const rootKeys = [await generate(), await generate(), await generate()];
const [targets, snapshot, timestamp] = [await generate(), await generate(), await generate()];

// create the root over the public keys, lasting a year
const root = TrustedRoot.create(
    1,
    rootKeys.map((key) => key.public),
    { targets: targets.public, snapshot: snapshot.public, timestamp: timestamp.public },
    "2027-11-12T00:00:00Z",
    environment,
);

// sign it with two of the three root keys
for (const key of rootKeys.slice(0, 2)) {
    await key.sign(root);
}
```

A `SigningKey` signs the metadata of one role.
Targets last 365 days, and snapshots and timestamps 14.

```ts excerpt src/publish/key.ts
/** An offline or automated TUF signing key. */
export class SigningKey {
    /** Generate an independent key in a scheme for one metadata role. */
    static async generate(scheme: SigningScheme, crypto: Crypto): Promise<SigningKey>;
    /** Import a PKCS#8 PEM key and derive its public identity. */
    static async import(privateKey: string, crypto: Crypto): Promise<SigningKey>;
    /** Sign metadata's canonical bytes, adding the signature under this key's id. */
    async sign(metadata: Metadata<Root | Timestamp | Snapshot | Targets>): Promise<void>;
}
```

`TrustedRoot` and `ReleaseRepository` verify and write the feed's metadata.

| Verb                                                                                    | What it does                                                   |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `TrustedRoot.create(version, roots, keys, expires, environment)`                        | creates an unsigned root over the public keys                  |
| `TrustedRoot.verify`, `.authenticate`, `.read`                                          | checks a root or a rotation against both quorums, or reads one |
| `ReleaseRepository.create(directory, revision, root, keys, distributions, environment)` | publishes releases, toolchains and installers                  |
| `ReleaseRepository.renew(directory, revision, root, keys, targets, environment)`        | signs the existing targets again before they lapse             |
| `ReleaseRepository.read`, `.write`                                                      | reads and authenticates the feed, or writes new targets        |

## Comparison

### The Update Framework

Roots, targets, snapshots, timestamps and their expiry follow TUF, verified by `tuf-js`.
An update downloads only the files that changed.

| TUF                                 | `@destack/update`             | Difference                               |
| ----------------------------------- | ----------------------------- | ---------------------------------------- |
| `root.json`                         | `TrustedRoot`                 | two of three root keys                   |
| a target file                       | a release's signed `Manifest` | files as blobs by digest                 |
| `Updater.refresh`, `downloadTarget` | `check`, `download`           | under an installation lock               |
| none                                | `stage`, `activate`           | verified and refreshed before activation |
| key thresholds, expiry              | key thresholds, expiry        |                                          |

### Sparkle

Daily checks, background staging and restart prompts follow Sparkle, over a TUF feed.

| Sparkle                 | `@destack/update`              | Difference                        |
| ----------------------- | ------------------------------ | --------------------------------- |
| the appcast             | the TUF feed                   | signed metadata with key rotation |
| "Check for Updates…"    | `distribution.checkForUpdates` | a command of the device           |
| "Install and Relaunch"  | `distribution.restartToUpdate` | also restarts the machine         |
| automatic checks, daily | the machine's daily `stage`    |                                   |
