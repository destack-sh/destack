# @destack/installation

Install packages in a space with their dependencies, and apply their resources, bindings and deployments.

## Overview

`@destack/installation` runs a space's installations, like apt for dependencies and Pulumi for plans.
You install packages with their dependencies, review and apply plans of their resources, and deploy their builds together.

1. **Installations**: install a package in a space as an `installation` row.
2. **Dependencies**: install what an installation requires as `automatic` installations, and remove what nothing requires.
3. **Plans**: apply the resources a package declares, and approve the plans that need it.
4. **Builds**: compile a package from a commit as a `build`, and push its image.
5. **Journeys**: list an app's first steps, each done at a count of objects.
6. **Deployments**: switch the `installation-revision`s a space serves together in a `deployment`.

## Reference

### Installations

#### installation

An `installation` is a package installed in a space, and a space has one installation per package.
Creating an installation installs the distribution's release of a package, and its dependencies with it.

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
        trust: "trusted",
    });

    return created.id;
}
```

An installation's `source` describes where its code comes from.

| `source.kind`  | What the installation runs                                        |
| -------------- | ----------------------------------------------------------------- |
| `distribution` | the release the machine's distribution ships, moving with Destack |
| `channel`      | the release a channel such as `latest` points at, moving with it  |
| `release`      | one release of the package, by version                            |
| `build`        | a build of its space                                              |
| `checkout`     | a computer's working tree, live                                   |

An installation's `trust` decides where Home shows its views.

| `trust`     | Where Home shows its views                                 |
| ----------- | ---------------------------------------------------------- |
| `trusted`   | mounted in Home's page, when Home's build runs its bundles |
| `untrusted` | framed at the installation's own origin                    |

### Dependencies

#### installation.kind

The space installs the packages an installation's build requires, starting from its `manual` installations.

- **Missing**: the space installs a required package as `automatic`, at the machine's release.
- **Protocol**: a required protocol, such as `@destack/registry`, installs the package serving it, such as the forge.
- **Unrequired**: the space removes an `automatic` installation nothing requires any more.
- **Excluded**: the space refuses an application whose range excludes the machine's release.
- **Home**: the space installs its Home when it is created, and only deleting the space removes it.

### Plans

#### installation.plan

An installation applies the resources its package declares as a plan, and a risky plan waits for approval.
The plan's request asks the space's managers through an `approval`; approving it lets the installation apply the plan.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";
import type objectPackage from "@destack/object/package";

/** Approve an installation's waiting plan. */
export async function approvePlan(
    installations: ObjectClient<ObjectsOf<typeof installationPackage>>,
    objects: ObjectClient<ObjectsOf<typeof objectPackage>>,
    spaceId: Identifier<"space">,
    id: Identifier<"installation">,
): Promise<void> {
    const planned = await installations.installation.plan({ scope: spaceId, id });
    const approval = planned?.approval ?? null;
    if (approval?.state === "requested") {
        await objects.approval.approve({ scope: spaceId, id: approval.id });
    }
}
```

### Builds

#### build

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
    // compile on the space's runner, or return the live build of the same commit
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

#### defineJourney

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

#### installation.reconcile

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
A journey's title is a goal, and its step titles are what the person does.

| Text                | Shape                           | Write                                        |
| ------------------- | ------------------------------- | -------------------------------------------- |
| journey title       | the goal                        | "Plan your first project"                    |
| journey description | what it gets you                | "Make a project and plan its work as tasks." |
| step title          | a short imperative              | "Make a project"                             |
| step description    | what it is for and how to do it | "Name it after what you are working on."     |

## Comparison

### Pulumi

Resources declared in code and applied as plans follow Pulumi, with a plan per installation.

| Pulumi                 | `@destack/installation` | Difference                        |
| ---------------------- | ----------------------- | --------------------------------- |
| a stack                | a space                 | a plan per installation           |
| `pulumi preview`, `up` | installation plans      | risky plans wait for approval     |
| package versions       | releases and tags       | tags like npm's dist-tags         |
| none                   | the deployment          | every revision in one transaction |

### apt

Dependencies follow the manual and automatic packages of apt.

| apt                            | `@destack/installation`     | Difference             |
| ------------------------------ | --------------------------- | ---------------------- |
| a manually installed package   | a `manual` installation     |                        |
| an automatically installed one | an `automatic` installation |                        |
| `Essential: yes`               | the space's Home            | removed with the space |
