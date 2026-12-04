# @destack/installation

Install packages in a space with their dependencies, and apply their resources, bindings and deployments.

## Overview

`@destack/installation` runs a space's installations: packages that follow releases, reviewed plans, builds and deployments.

1. **Installations**: install a package in a space as an `installation` row, and its dependencies with it.
2. **Plans**: apply the resources a package declares, and approve the plans that need it.
3. **Builds**: compile a package from a commit as a `build`, and push its image.
4. **Deployments**: switch the `installation-revision`s a space serves together in a `deployment`.

### Installations

An `installation` is a package installed in a space, and a `route` a path under a domain it serves.
A space has one installation per package.
Each space installs its Home at its creation, and only deleting the space removes it.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { PackageId } from "@destack/package";
import type { Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";

/** Install the distribution's release of a package, which installs its dependencies. */
export async function install(
    client: ObjectClient<ObjectsOf<typeof installationPackage>>,
    spaceId: Identifier<"space">,
    packageId: PackageId,
): Promise<Identifier<"installation">> {
    const created = await client.installation.create({
        scope: spaceId,
        packageId,
        name: "notes",
        source: { kind: "distribution" },
    });

    return created.id;
}
```

| Field         | What it is                                                            |
| ------------- | --------------------------------------------------------------------- |
| `name`        | the installation's URL name, the package name by default              |
| `source`      | where its code comes from: the distribution, a release, a channel, a build, a checkout |
| `kind`        | how it came to be: `manual`, or `automatic` for another that requires it |
| `bindings`    | the targets it selects for its package's declarations                 |
| `status`      | whether it serves requests                                            |
| `compute`     | its workloads' compute settings                                       |
| `allowed`     | the optional capabilities approved at its request                     |
| `directories` | the directories its `files` capability may use                        |
| `parent`      | the installation of its space it is browsable below                   |

### Dependencies

An installation's revision requires the installable packages its build's manifest requires.
The space installs each missing one as `automatic`, and uninstalls an `automatic` one nothing requires any more.
A package the machine ships installs at the machine's release, and refuses an application whose range excludes it.

### Plans

An installation applies the resources its package declares as a plan, and a risky plan waits for approval.

`installation.approve` names the plan's digest, and deploys the plan it accepts.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Digest, Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";

/** Approve an installation's waiting plan. */
export async function approvePlan(
    client: ObjectClient<ObjectsOf<typeof installationPackage>>,
    spaceId: Identifier<"space">,
    id: Identifier<"installation">,
    plan: Digest,
): Promise<void> {
    await client.installation.approve({ scope: spaceId, id, plan });
}
```

### Builds

A `build` is a package compiled from a commit or pulled as a release, stored by its image.
The space's runner compiles the package at the commit, and `push` sends its image to its account's forge.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { AccountReference } from "@destack/account/object";
import type { Commit, Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";

/** Build a commit's package for Bun, and push its image to its account's forge. */
export async function buildCommit(
    client: ObjectClient<ObjectsOf<typeof installationPackage>>,
    spaceId: Identifier<"space">,
    repository: Identifier<"repository">,
    commit: Commit,
    account: AccountReference,
): Promise<void> {
    // compile on the space's runner, or answer the live build of the same commit
    const build = await client.build.create({
        spaceId,
        source: { kind: "commit", repository, commit, directory: "." },
        outputs: ["bun"],
    });

    // push the build's image
    await client.build.push({ spaceId, id: build.id, account });
}
```

### Deployments

`installation.reconcile` targets a build of the space, or the build of what the installation follows, and applies what its plan allows.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";

/** Deploy an installation at a build of its space. */
export async function deployBuild(
    client: ObjectClient<ObjectsOf<typeof installationPackage>>,
    spaceId: Identifier<"space">,
    id: Identifier<"installation">,
    build: Identifier<"build">,
): Promise<void> {
    await client.installation.reconcile({ scope: spaceId, id, build });
}
```

## Comparison

### Pulumi

Resources declared in code and applied as plans follow Pulumi.

| Pulumi                 | `@destack/installation`   | Difference                                                 |
| ---------------------- | ------------------ | ---------------------------------------------------------- |
| a stack                | a space            | Each installation applies its package's resources.         |
| `pulumi preview`, `up` | installation plans | Each step has a risk, and risky plans wait for approval.   |
| package versions       | releases and tags  | Tags resolve to versions, as npm's dist-tags do.           |
| none                   | the deployment     | Switches every installation's revision in one transaction. |

### apt

Dependencies follow apt's manual and automatic packages.

| apt                            | `@destack/installation`               | Difference                                     |
| ------------------------------ | ------------------------------ | ---------------------------------------------- |
| a manually installed package   | a `manual` installation        | Resolution walks from these.                   |
| an automatically installed one | an `automatic` installation    | Removed once nothing requires it.              |
| `Essential: yes`               | the space's Home               | Only deleting the space removes it.            |
