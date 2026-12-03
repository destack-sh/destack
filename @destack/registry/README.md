# @destack/registry

Publish and resolve packages, releases and channels, and push builds and Git, through the registry a space installs.

## Overview

`@destack/registry` is the npm registry's model as a protocol: object types and mounts that any package can implement, such as the forge in every account's home.

1. **Publishing**: push an image, and publish the account's packages in it as `release` objects.
2. **Channels**: point named lines of releases, such as `latest`, at a release.
3. **Resolution**: find a release's image by its version or channel with `Release.find`.
4. **Mounts**: serve builds, npm clients and Git below the registry's mounts.
5. **Implementation**: implement the protocol in your own package.

For example, this is how you find the image of a package's release in the home of the account that claims it.

```ts
import type { Directory, Session } from "@destack/account/client";
import { ReleaseSelection } from "@destack/object";
import type { PackageId } from "@destack/package";
import { packageObject, Release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import type { Identifier } from "@destack/schema";

/** Find the image of a package's release, by its version or channel. */
export async function resolveImage(
    directory: Directory,
    session: Session,
    home: (account: Identifier<"account">) => Promise<Identifier<"space">>,
    packageId: PackageId,
    release: string,
) {
    // find the publisher's home, and call its registry
    const account = await directory.owner(packageObject, packageId);
    if (account === undefined) {
        throw new Error(`publisher of '${packageId}' not found`);
    }
    const spaceId = await home(account);
    const registry = session.client(registryPackage, { partition: spaceId, url: directory });

    return (await Release.find(registry, spaceId, packageId, ReleaseSelection.of(release))).image;
}
```

## Reference

### Publishing

A publisher pushes the image below its handle, then publishes once: the forge releases the account's packages in it, required ones first.

```ts
import { RemoteBuildStore, type BuildStore } from "@destack/build/store";
import type { Environment } from "@destack/environment";
import type { Fetch } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import type { AccountReference } from "@destack/account/object";
import registryPackage from "@destack/registry/package";
import type { Digest, Identifier } from "@destack/schema";

/** Publish a stored image's packages, built from a commit, at an account's forge. */
export async function publish(
    store: BuildStore,
    image: Digest,
    commit: string,
    forge: { readonly url: string; readonly fetch: Fetch; readonly home: Identifier<"space"> },
    account: AccountReference,
    handle: string,
    environment: Environment,
) {
    // push the image's objects below the account's handle
    const builds = `${forge.url}${registryPackage.mounts.builds.path}/${handle}/`;
    await new RemoteBuildStore(builds, forge.fetch).push(store, [image]);

    // publish the account's packages in it
    const registry = ObjectCollection.http(registryPackage, forge, environment);
    const { releases } = await registry.package.publish({
        spaceId: forge.home,
        account,
        image,
        commit,
    });

    return releases;
}
```

`package.publish` takes `visibility` when given, else the `publishConfig.access` of the image's `package.json`.

| Procedure                | What it does                                                            |
| ------------------------ | ----------------------------------------------------------------------- |
| `package.publish`        | publishes the account's packages in a pushed image, required ones first |
| `package.next`           | reads the version the next release of a package name takes              |
| `release.deprecate`      | deprecates a release, which still resolves with its message             |
| `reference.list`, `.get` | read a repository's branches and tags                                   |
| `repository.open`        | leases access to a repository's Git                                     |

### Channels

Each channel is a dist-tag: npm clients read `latest` and the others by name, and no channel points at a yanked release.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type registryPackage from "@destack/registry/package";
import type { Identifier } from "@destack/schema";

/** Point a package's next channel at a release. */
export async function promote(
    client: ObjectClient<ObjectsOf<typeof registryPackage>>,
    spaceId: Identifier<"space">,
    packageId: Identifier<"package">,
    release: Identifier<"release">,
) {
    await client.channel.create({
        spaceId,
        parent: { id: packageId },
        name: "next",
        release: { id: release },
    });
}
```

A channel's `name` is unique within its package.

| Procedure        | What it does                                                   |
| ---------------- | -------------------------------------------------------------- |
| `channel.create` | points a channel at a release, moving it once it exists        |
| `channel.delete` | removes a channel, refusing `latest` while any release is left |

### Resolution

`Release.find` reads the release a `ReleaseSelection` picks, a version or a channel, with its image.

```ts
import { ReleaseSelection } from "@destack/object";

// pick a channel, then a version
export const next = ReleaseSelection.of("next");
export const pinned = ReleaseSelection.of("2026.11.0");
```

### Mounts

Each mount serves one protocol, and the package lists them by name.

```ts
import registryPackage from "@destack/registry/package";

// the mounts' paths
export const paths = Object.values(registryPackage.mounts).map((mount) => mount.path);
```

Each path sits below the origin of the home that installs the registry.

| Mount    | What it serves                                                                     |
| -------- | ---------------------------------------------------------------------------------- |
| `builds` | images, builds and their files, which `RemoteBuildStore` pushes and reads          |
| `npm`    | a read-only npm registry: each package's listing and each release's source tarball |
| `git`    | Git's smart HTTP protocol, at `/@<handle>/<name>.git`                              |

### Implementation

A package implements the registry's object types, and serves builds at its `builds` mount.

```ts
import registryPackage from "@destack/registry/package";

// the protocol a forge implements
export const protocols = [registryPackage];
```

## Comparison

### npm registry

Packages, versions and dist-tags follow the npm registry.

| npm registry          | `@destack/registry`    | Difference                                                   |
| --------------------- | ---------------------- | ------------------------------------------------------------ |
| a tarball per version | a release by its image | Builds and images are pushed as an OCI client pushes images. |
| one registry          | each publisher's       | Any package can implement it, in the publisher's home.       |
| dist-tags             | `channel`              | Objects installations follow.                                |
| `npm deprecate`       | `release.deprecate`    | Deprecated releases still resolve, with a message.           |
| `npm install`         | the `npm` mount        | Read-only: a listing and each release's source tarball.      |
| `pnpm -r publish`     | `package.publish`      | One publish releases an image's packages, required first.    |
