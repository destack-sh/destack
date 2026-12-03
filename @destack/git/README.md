# @destack/git

Declare Git storage in Destack and keep its repositories locally or in Cloudflare Artifacts.

## Overview

`@destack/git` is Git storage as a resource: bare repositories, short-lived leases, and local and Cloudflare backends.

1. **Repositories**: declare storage with `defineGitStorage`, then create, list and delete repositories through `GitStorage`.
2. **Leases**: give a Git client short-lived access to a repository with a `Lease`, or check out one commit with `GitLease`.
3. **Backends**: keep repositories in a directory with `LocalGitStorage`, or in Cloudflare Artifacts with `ArtifactsStorage`.

For example, this is how you declare a storage, create a repository, lease it for a push, and list its branches.

```ts
import { defineGitStorage, type GitStorage } from "@destack/git";

// declare the package's Git storage
export const repositories = defineGitStorage({ name: "repositories" });

/** Create the site's repository, lease it for a push, and list its branches and tags. */
export async function createSite(storage: GitStorage) {
    // create the repository
    const remote = await storage.create("site");

    // lease write access, and list the branches
    const lease = await storage.open("site", "write");
    const listing = await storage.references("site");

    return { remote, lease, listing };
}
```

## Reference

### Repositories

#### GitStorage

A `GitStorage` keeps bare repositories by identifier.

```ts
import type { GitStorage } from "@destack/git";

/** Remove a site's repository and its history. */
export async function removeSite(storage: GitStorage) {
    await storage.delete("site");
}
```

Its `provider` is `"local"` or `"cloudflare-artifacts"`.

| Verb                                     | What it does                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| `GitStorage.create(id)`                  | creates an empty repository with `HEAD` at `main`, and answers its remote URL    |
| `GitStorage.references(id)`              | lists the branches, tags and default branch in a `GitListing`                    |
| `GitStorage.open(id, mode)`              | leases a Git client `"read"` or `"write"` access to the repository               |
| `GitStorage.serve(lease, path, request)` | answers a Git smart HTTP request below a leased repository, such as `/info/refs` |
| `GitStorage.delete(id)`                  | deletes the repository and its history, passing one already gone                 |

#### GitListing

A `GitListing` is a repository's default branch and its references.

```ts
import type { GitListing } from "@destack/git";

/** Read the commit a listing's default branch points at. */
export function head(listing: GitListing) {
    return listing.references.find((reference) => reference.name === listing.defaultReference)
        ?.commit;
}
```

`GitAdvertisement.read(lease, fetch)` reads one from any smart HTTP remote.

| Field              | What it is                                                                         |
| ------------------ | ---------------------------------------------------------------------------------- |
| `defaultReference` | the branch `HEAD` points at, such as `refs/heads/main`, or `null` when it has none |
| `references`       | each branch and tag as `{ name, object, commit }`                                  |
| `name`             | the full name, such as `refs/heads/main` or `refs/tags/v1`                         |
| `object`           | the object the reference points at: a commit, or an annotated tag                  |
| `commit`           | the commit the reference peels to                                                  |

### Leases

A `Lease`, from `@destack/resource`, is a remote URL with the headers Git sends through `http.extraHeader`.

```ts
import type { Lease } from "@destack/resource";

/** Write the Git arguments that send a lease's headers. */
export function gitArguments(lease: Lease): string[] {
    return Object.entries(lease.headers).flatMap(([name, value]) => [
        "-c",
        `http.extraHeader=${name}: ${value}`,
    ]);
}
```

`GitLease.checkout(lease, commit, directory, environment, signal)` fetches one commit without history.

| Storage                                         | Lease                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| `LocalGitStorage`                               | the repository's `file://` URL, without headers, never lapsing         |
| `ArtifactsStorage`                              | the Artifacts remote with a bearer token of the mode, lasting one hour |
| `GitCredential.lease(credential, remote, mode)` | a remote with a basic credential, lapsing with it                      |

### Backends

Each backend is a `GitStorage` with its resource provider.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalGitStorage } from "@destack/git/local";

// keep repositories below a directory
export const storage = new LocalGitStorage("/var/destack/git", BunEnvironment.system);
```

Each entry also exports the resource provider that creates its storages.

| Storage                                          | Entry                     | Provider                                                   |
| ------------------------------------------------ | ------------------------- | ---------------------------------------------------------- |
| `new LocalGitStorage(directory, environment)`    | `@destack/git/local`      | `localGitProvider`: a directory per resource               |
| `new ArtifactsStorage(namespace, prefix, fetch)` | `@destack/git/cloudflare` | `artifactsProvider`: names below the resource's identifier |

## Examples

### Keep repositories in a directory

`LocalGitStorage` keeps repositories in a directory.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { LocalGitStorage } from "@destack/git/local";

// keep repositories in a directory, and create one
const storage = new LocalGitStorage("/var/lib/destack/repositories", BunEnvironment.system);
await storage.create("site");
```

### Build a commit

`GitLease.checkout` fetches one commit through a read lease.

```ts
import type { GitStorage } from "@destack/git";
import { GitLease, type LocalGitEnvironment } from "@destack/git/local";

/** Check a commit of the site out into a directory to build it. */
export async function checkOutSite(
    storage: GitStorage,
    commit: string,
    directory: string,
    environment: LocalGitEnvironment,
    signal: AbortSignal,
) {
    // fetch the commit through a read lease
    const lease = await storage.open("site", "read");
    await GitLease.checkout(lease, commit, directory, environment, signal);
}
```

### Push a working tree to its checkout's reference

`GitLease.set` points a leased repository's reference, such as `GitReference.checkout(machine, checkout)`, at a local commit.

```ts
import { GitReference } from "@destack/git";
import { GitLease, type LocalGitEnvironment } from "@destack/git/local";
import type { Lease } from "@destack/resource";

export async function pushCheckout(
    lease: Lease,
    root: string,
    commit: string,
    environment: LocalGitEnvironment,
    signal: AbortSignal,
) {
    await GitLease.set(
        lease,
        root,
        GitReference.checkout("machine-1", "checkout-1"),
        commit,
        environment,
        signal,
    ); // refs/checkouts/machine-1/checkout-1
}
```

### Read a remote's branches

`GitAdvertisement.read` lists any smart HTTP remote's branches and tags.

```ts
import { GitAdvertisement, GitCredential } from "@destack/git";

/** List a GitHub repository's branches and tags with an installation token. */
export async function readBranches(repository: string, token: string, expiresAt: number) {
    // lease the remote with the token as a basic credential
    const credential = { username: "x-access-token", password: token, expiresAt };
    const lease = GitCredential.lease(credential, repository, "read");

    return await GitAdvertisement.read(lease, fetch);
}
```
