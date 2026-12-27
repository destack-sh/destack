# @destack/forge

Host the Git repositories of accounts and publish, resolve and distribute their apps.

## Overview

`@destack/forge` is code hosting in every account's home, like GitHub with packages released as images.
You host Git repositories, and publish packages as releases under tags through `@destack/registry`.

1. **Installation**: install the forge in an account's home.
2. **Repositories**: host, mirror and push Git repositories as `repository` objects.
3. **Releases**: publish a package's image as a `release`, tag it, and deprecate it.
4. **npm clients**: install releases with npm's clients.

For example, this is how you create a hosted repository, and lease write access to push to it.

```ts
import type { AccountReference } from "@destack/account/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type registryPackage from "@destack/registry/package";
import type { Identifier } from "@destack/schema";

/** Create a hosted repository, and lease a Git client write access. */
export async function createSite(
    client: ObjectClient<ObjectsOf<typeof registryPackage>>,
    spaceId: Identifier<"space">,
    account: AccountReference,
) {
    // create the repository on the forge
    const site = await client.repository.create({
        spaceId,
        account,
        name: "site",
        hosting: "platform",
    });

    // lease a URL and headers to push with
    return await client.repository.push({ spaceId, id: site.id });
}
```

## Reference

### Installation

Every space comes with the forge, its Git storage and its credential vault.

```sh
destack installation forge
```

### Repositories

#### Hosting

A hosted repository lives at `https://destack.app/@<handle>/<name>.git`, and Git clones and pushes it there.

```sh
git clone https://destack.app/@ada/site.git
```

#### Mirrors

A mirror reads its references with the credential in the vault of the forge.

```ts
import type registryPackage from "@destack/registry/package";
import type { AccountReference } from "@destack/account/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Mirror a Git remote with a token, and read its branches. */
export async function mirrorSite(
    client: ObjectClient<ObjectsOf<typeof registryPackage>>,
    spaceId: Identifier<"space">,
    account: AccountReference,
    token: string,
) {
    // create the mirror, then read its origin's references
    const remote = "https://github.com/example/site.git";
    const site = await client.repository.create({
        spaceId,
        account,
        name: "site",
        hosting: "git",
        remote,
        authentication: "credential",
        credential: { user: "x-access-token", password: token },
    });
    await client.repository.refresh({ spaceId, id: site.id });
}
```

### Releases

#### Publishing

`destack publish` builds a checkout's package in the space, pushes its image, and releases it under a tag.

```sh
destack publish ./@example/site --tag latest
```

`release.create` takes a pushed image, at the version of its root build, and refuses while a required package has no release in range.
Prereleases are dev versions, and the forge retains the newest and the tagged prereleases of each package, and deletes the rest.

```sh
destack releases --where 'package.name = "@example/site"'
```

#### Deprecation

A deprecated release still resolves, with a message that points to the release to use.

```ts
import type registryPackage from "@destack/registry/package";
import type { AccountReference } from "@destack/account/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Deprecate a release in favour of a newer one. */
export async function deprecate(
    client: ObjectClient<ObjectsOf<typeof registryPackage>>,
    spaceId: Identifier<"space">,
    id: Identifier<"release">,
) {
    await client.release.deprecate({ spaceId, id, message: "use 2026.11.0" });
}
```

### npm clients

The forge serves npm clients below its `/.npm` mount and a universe's identifier, read-only: a package's listing, and each release's sources as a tarball.
A release stores its tarball and its listing entry at publish, except for packages the engine ships, which npm clients cannot install.

```sh
npm install @example/site --registry "https://destack.app/.npm/$UNIVERSE"
```

## Examples

### Test with a forge

`TestForge` serves an account's home with the forge installed.

```ts
import { TestForge } from "@destack/forge/test";

// open a forge, sign its owner in, and find the packages
const forge = await TestForge.open();
const owner = await forge.signOwnerIn();
const packages = await forge.client(owner).package.findMany({ scope: forge.home.id });
```

## Comparison

### GitHub

Repositories, releases and tags follow GitHub, with each account's repositories in its home.

| GitHub          | `@destack/forge`    | Difference                     |
| --------------- | ------------------- | ------------------------------ |
| repositories    | `repository`        | mirrors any Git remote         |
| releases        | `release`           | an image of builds, by content |
| one global host | each account's home | in the region of the account   |
