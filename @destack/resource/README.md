# @destack/resource

Declare the resources a package uses, bind their clients in a workload, and plan their changes.

## Overview

`@destack/resource` is infrastructure as packages declare it: resource declarations, clients bound per call, and providers that plan and apply changes.

1. **Declarations**: declare a resource of a kind, such as a bucket or a database, with `ResourceDeclaration`.
2. **Clients**: read a resource's client for the current call from a `ResourceContext`, and a credential from a `Secret`.
3. **Plans**: review the steps that change resources as a `Plan`, each with its risk.
4. **Providers**: manage one kind's resources on a host with a `Provider`.

For example, this is how you declare a queue, bind its client, and send a job through it.

```ts
import { defineKind } from "@destack/package";
import { ResourceDeclaration } from "@destack/resource";
import { ResourceContext } from "@destack/resource/context";
import { schema } from "@destack/schema";

/** A queue's client. */
interface Queue {
    readonly send: (body: string) => Promise<void>;
}

// declare a kind of queue, and this package's jobs queue
const QueueKind = defineKind({ name: "queue", provisioned: { spec: schema.object({}) } });
export const jobs = new ResourceDeclaration<Queue>(import.meta.destack.package, QueueKind, {
    name: "jobs",
    spec: {},
});

// bind the client, then send a job
const context = new ResourceContext().bind(jobs, { send: async () => undefined });
await jobs.get(context).send("resize photo-1");
```

## Reference

### Declarations

`new ResourceDeclaration(owner, kind, { name, spec })` declares a resource, and `provision` places it in a stack.

```ts
import type { ResourceDeclaration } from "@destack/resource";

/** Keep a resource's content for 30 days after it is deleted. */
export function keepForAMonth(resource: ResourceDeclaration<unknown>) {
    return resource.provision({ retention: { within: { days: 30 } } });
}
```

`ResourceDeclaration.get` reads the client a host bound for the current call.

| Verb                                                                  | What it does                                                                     |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `ResourceDeclaration.get(context)`                                    | reads the client bound to the current call                                       |
| `ResourceDeclaration.provision(options)`                              | describes the resource a stack creates, with its placement, retention and labels |
| `ResourceDeclaration.describe()`                                      | describes the declaration as its kind does: its name and spec                    |
| `ResourceDeclaration.state()`                                         | describes the state the resource must hold                                       |
| `ResourceDeclaration.toJSON()`, `ResourceDeclaration.fromJSON(value)` | writes and reads the declaration as JSON                                         |

`ResourceDeclaration.provision` takes these options.

| Option      | What it is                                                                              |
| ----------- | --------------------------------------------------------------------------------------- |
| `placement` | `{ provider, location, machine }`, where the resource lives                             |
| `retention` | `"delete"`, `"forever"` or `{ within: duration }`, what deleting it does to its content |
| `labels`    | labels by name                                                                          |

### Clients

A host binds each client to a `ResourceContext` with `bind`, and a declaration's `get` reads it for the current call.

```ts
import type { ResourceDeclaration } from "@destack/resource";
import type { ResourceContext } from "@destack/resource/context";

/** A queue's client. */
type Queue = { readonly send: (body: string) => Promise<void> };

/** Send a job through the queue bound to this call. */
export async function resize(jobs: ResourceDeclaration<Queue>, context: ResourceContext) {
    await jobs.get(context).send("resize photo-1");
}
```

A `Secret` reads a credential's current version, and an `ExternalClient` calls an API through the host's egress.

```ts
import { Secret, SecretReading } from "@destack/resource";

// read a token from an operator's environment variable
const token = Secret.of("sk-test-123");
export const text = SecretReading.text(await token.read());
```

### Plans

A `Plan` is its steps in order, and why it stops early.

```ts
import { Plan } from "@destack/resource";

/** Ask a person to review a plan that can lose or break anything. */
export function needsReview(plan: Plan): boolean {
    return Plan.isAtLeast(plan, "backward-incompatible");
}
```

A step's `risk` says what it can do to readers and content.

| Risk                    | What the step can do                                 |
| ----------------------- | ---------------------------------------------------- |
| `safe`                  | nothing a reader notices                             |
| `fallible`              | fail on existing content, such as a new unique index |
| `backward-incompatible` | break readers of the previous release                |
| `destructive`           | lose content                                         |
| `privileged`            | grant access                                         |

`Plan` reads and joins plans, and each step is one of eight actions, such as `create` or `grant`.

| Verb                         | What it does                                                      |
| ---------------------------- | ----------------------------------------------------------------- |
| `Plan.classify(plan)`        | reads its highest risk, `safe` when empty                         |
| `Plan.isAtLeast(plan, risk)` | reports whether its highest risk is at least a risk               |
| `Plan.join(plans)`           | joins plans in order, collecting every problem                    |
| `Plan.digest(plan, crypto)`  | digests its steps, so an apply runs exactly the plan a review saw |

### Providers

A `Provider` manages one kind's resources on a host, and each member is optional.

| Member         | What it does                                                         |
| -------------- | -------------------------------------------------------------------- |
| `kind`, `code` | the kind it manages, and its code on resources, such as `sqlite`     |
| `reconcile`    | plans and applies the steps to a resource's desired state            |
| `provision`    | creates and destroys the resources it hosts                          |
| `open`         | opens a resource's content as a database                             |
| `fence`        | refuses writes while a transfer copies the content                   |
| `snapshot`     | copies the content at a point in time into a content-addressed store |
| `rewrap`       | rewraps the rows bound to this host for another host                 |

## Examples

### Provision a resource

`provision` describes the resource a stack creates: where it lives, and what deleting it does.

```ts
import { defineKind } from "@destack/package";
import { ResourceDeclaration } from "@destack/resource";
import { schema } from "@destack/schema";

// declare a queue kind and this package's jobs queue
const QueueKind = defineKind({ name: "queue", provisioned: { spec: schema.object({}) } });
const jobs = new ResourceDeclaration(import.meta.destack.package, QueueKind, {
    name: "jobs",
    spec: {},
});

// place it on a provider, kept 30 days after deletion
export const provisioned = jobs.provision({
    placement: { provider: "local" },
    retention: { within: { days: 30 } },
    labels: { team: "billing" },
});
```

### Write a provider

A provider with only `provision` creates and destroys one kind's resources, here as directories.

```ts
import { join } from "node:path";
import type { FileSystem } from "@destack/environment";
import { defineKind } from "@destack/package";
import type { Provider, ResourceRecord } from "@destack/resource";
import { schema } from "@destack/schema";

// declare the kind the provider manages
const QueueKind = defineKind({ name: "queue", provisioned: { spec: schema.object({}) } });

/** Keep each queue as a directory below a host directory. */
export function directoryProvider<Object>(
    directory: string,
    object: Object,
    files: FileSystem,
): Provider<typeof QueueKind, Object> {
    // place each resource below the directory by its identifier
    const path = (resource: Pick<ResourceRecord, "id">) => join(directory, resource.id);

    return {
        kind: QueueKind,
        code: "directory",
        object,
        provision: {
            isPure: false,
            provision: async (resource) => {
                await files.mkdir(path(resource), { recursive: true });

                return { reference: resource.id };
            },
            destroy: (resource) => files.remove(path(resource), { recursive: true, force: true }),
        },
    };
}
```

### Call an external API

`fetch` calls a path below the API's address, and the egress adds the credential.

```ts
import type { ExternalClient } from "@destack/resource";

/** List the customers of a payment API. */
export async function listCustomers(api: ExternalClient): Promise<unknown> {
    const response = await api.fetch("/v1/customers");

    return await response.json();
}
```

### Review a plan

`Plan.classify` reads a plan's risk, and `Plan.digest` names the exact steps an approval covers.

```ts
import { Plan } from "@destack/resource";
import { BunEnvironment } from "@destack/environment/bun";

// plan a new column and a dropped one
const plan: Plan = {
    steps: [
        {
            action: "create",
            target: "table/note/column/priority",
            risk: "safe",
            detail: "add column priority",
        },
        {
            action: "delete",
            target: "table/note/column/color",
            risk: "destructive",
            detail: "drop column color",
        },
    ],
};

// read its risk and digest
const risk = Plan.classify(plan);
const digest = await Plan.digest(plan, BunEnvironment.system.crypto);
```

## Comparison

### Terraform and Kubernetes

Kinds follow Kubernetes' custom resources, and providers follow Terraform's.
Every plan step has a risk, and risky plans wait for approval.

| Prior art                  | `@destack/resource`           | Difference                                                         |
| -------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| a CustomResourceDefinition | `defineKind({ provisioned })` | Declared by a package for the packages that use it.                |
| a Terraform provider       | `Provider`                    | Also opens, fences and snapshots content for transfers.            |
| `terraform plan`           | `Plan`                        | Each step has a risk, and the space approves a plan by its digest. |
| a Worker's `env` bindings  | `ResourceContext`             | The same, bound per call.                                          |
