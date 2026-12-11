# @destack/installation

Install packages in a space with their dependencies, and apply their resources, bindings and deployments.

## Overview

`@destack/installation` runs a space's installations: packages that follow releases, reviewed plans, builds and deployments.

1. **Installations**: install a package in a space as an `installation` row.
2. **Dependencies**: install what an installation requires as `automatic` installations, and remove what nothing requires.
3. **Plans**: apply the resources a package declares, and approve the plans that need it.
4. **Builds**: compile a package from a commit as a `build`, and push its image.
5. **Journeys**: list an app's first steps, each done at a count of objects.
6. **Deployments**: switch the `installation-revision`s a space serves together in a `deployment`.

## Reference

### Installations

An `installation` is a package installed in a space, and a space has one installation per package.
This installs the distribution's release of a package, and its dependencies with it.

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

An installation's `source` says where its code comes from.

| `source.kind`  | What the installation runs                                        |
| -------------- | ----------------------------------------------------------------- |
| `distribution` | the release the machine's distribution ships, moving with Destack |
| `channel`      | the release a channel such as `latest` points at, moving with it  |
| `release`      | one release of the package, by version                            |
| `build`        | a build of its space                                              |
| `checkout`     | a computer's working tree, live                                   |

### Dependencies

The space installs the packages an installation's build requires, starting from its `manual` installations.

- **Missing**: the space installs a required package as `automatic`, at the machine's release.
- **Protocol**: a required protocol, such as `@destack/registry`, installs the package serving it, such as the forge.
- **Unrequired**: the space removes an `automatic` installation nothing requires any more.
- **Excluded**: the space refuses an application whose range excludes the machine's release.
- **Home**: the space installs its Home when it is created, and only deleting the space removes it.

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

### Journeys

A journey lists an app's first steps, each done once `count` objects of its `type` match `where`.
Home shows each journey as a card until it is done or the person hides it.

```ts
import { t } from "@destack/locale";
import { defineJourney } from "@destack/installation/declare";
import { PackageId } from "@destack/package";

/** The package declaring projects and tasks. */
const TASKS = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** The journey from an empty space to a planned project. */
export const firstProject = defineJourney({
    name: "firstProject",
    title: t`Plan your first project`,
    description: t`Make a project and plan its work as tasks.`,
    steps: [
        {
            name: "project",
            title: t`Make a project`,
            description: t`A project groups the work toward one goal.`,
            type: { packageId: TASKS, type: "project" },
            count: 1,
        },
        {
            name: "plan",
            title: t`Plan its tasks`,
            description: t`Add a task for each piece of work.`,
            type: { packageId: TASKS, type: "task" },
            count: 3,
        },
    ],
});
```

### Deployments

`installation.reconcile` targets a build of the space, or the build of what the installation follows.
The space then applies each targeted revision as far as its plan allows.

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

## Conventions

### Copy

Journeys follow the copy conventions of [`@destack/locale`](../locale#copy).
A journey names a goal, and its steps name what the person does.

| Text                | Shape                           | Write                                    |
| ------------------- | ------------------------------- | ---------------------------------------- |
| journey title       | the goal                        | "Plan your first project"                |
| journey description | what it gets you                | "Set up a project and add its tasks."    |
| step title          | a short imperative              | "Create a project"                       |
| step description    | what it is for and how to do it | "Name it after what you are working on." |

## Comparison

### Pulumi

Resources declared in code and applied as plans follow Pulumi.

| Pulumi                 | `@destack/installation` | Difference                                                 |
| ---------------------- | ----------------------- | ---------------------------------------------------------- |
| a stack                | a space                 | Each installation applies its package's resources.         |
| `pulumi preview`, `up` | installation plans      | Each step has a risk, and risky plans wait for approval.   |
| package versions       | releases and tags       | Tags resolve to versions, as npm's dist-tags do.           |
| none                   | the deployment          | Switches every installation's revision in one transaction. |

### apt

Dependencies follow apt's manual and automatic packages.

| apt                            | `@destack/installation`     | Difference                          |
| ------------------------------ | --------------------------- | ----------------------------------- |
| a manually installed package   | a `manual` installation     | Resolution walks from these.        |
| an automatically installed one | an `automatic` installation | Removed once nothing requires it.   |
| `Essential: yes`               | the space's Home            | Only deleting the space removes it. |
