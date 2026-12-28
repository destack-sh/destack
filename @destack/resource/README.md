# @destack/resource

Declare the resources a package uses, bind their clients in a workload, and plan their changes.

## Overview

`@destack/resource` is infrastructure that packages declare, like Terraform providers with Kubernetes' custom resources.
You declare the resources a package uses, call their clients, and plan and apply their changes.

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

```ts excerpt src/declare/declaration.ts
/** An inert declaration of what a package binds, with access to a host-bound client. */
export class ResourceDeclaration<
    Client,
    Spec extends schema.Schema<JsonValue>,
> extends ResourceHandle<Client> {
    /** Describe the create input a stack provisions a resource of this declaration with. */
    provision(options: ResourceProvisionOptions = {});
    /** Describe the declaration by its kind: its name and spec. */
    describe(): ResourceDescription;
    /** Describe the state the resource must have, empty for resources without state. */
    state(): ResourceState;
    /** Describe the declaration as JSON: its declaring package, name, kind and spec. */
    toJSON(): JsonObject;
    /** Rebuild a declaration its JSON describes, without its connectors. */
    static fromJSON(value: unknown): ResourceDeclaration<unknown>;
}
```

`ResourceDeclaration.provision` takes these options.

```ts excerpt src/declare/declaration.ts
/** How a stack declares a resource: its placement, retention and labels. */
export interface ResourceProvisionOptions {
    /** The requested placement. */
    readonly placement?: ResourcePlacement;
    /** What deleting the resource does to its content. */
    readonly retention?: ResourceRetention;
    /** User-defined labels. */
    readonly labels?: LabelMap;
}
```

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

// read a token given in code
const token = Secret.of("sk-test-123");
export const text = SecretReading.text(await token.read());
```

### Plans

A `Plan` is its steps in order, and why it stops early.

```ts
import { Plan } from "@destack/resource";

/** Title the button that applies a plan. */
export function titleOf(plan: Plan): string {
    return Plan.needsApproval(plan) ? "Review" : "Apply";
}
```

A step's `risk` describes what it can do to readers and content.

| Risk                    | What the step can do                                 |
| ----------------------- | ---------------------------------------------------- |
| `safe`                  | nothing a reader notices                             |
| `fallible`              | fail on existing content, such as a new unique index |
| `backward-incompatible` | break readers of the previous release                |
| `destructive`           | lose content                                         |
| `privileged`            | grant access                                         |

`Plan` reads and joins plans, and each step is one of eight actions, such as `create` or `grant`.

| Verb                                      | What it does                                                   |
| ----------------------------------------- | -------------------------------------------------------------- |
| `Plan.classify(plan)`                     | reads its highest risk, `safe` when empty                      |
| `Plan.needsApproval(plan)`                | reports whether a step loses content or grants access          |
| `Plan.isApproved(plan, approval, crypto)` | reports whether an approval covers its steps                   |
| `Plan.join(plans)`                        | joins plans in order, collecting every problem                 |
| `Plan.digest(plan, crypto)`               | digests its steps, for an apply of the exact plan a review saw |

### Providers

A `Provider` manages one kind's resources on a host, and needs only its `kind`, `code` and `object`.

```ts excerpt src/provider/provider.ts
/** A technology a host manages one kind's resources with. */
export type Provider<
    Provisioned extends Kind<schema.Schema, Provisioning> = Kind<schema.Schema, Provisioning>,
    Object = unknown,
    Handle = never,
    Table = never,
    Row extends object = never,
    Controller = never,
> = {
    /** The resource kind managed. */
    readonly kind: Provisioned;
    /** The provider code recorded on resources and bindings, such as sqlite. */
    readonly code: string;
    /** The object type the kind's resources are in their space, such as a vault. */
    readonly object: Object;
    /** Reconcile resources toward their kind's desired state. */
    readonly reconcile?: Reconciler<Provisioned>;
    /** Create and remove the resources the provider hosts. */
    readonly provision?: Provisioner<Provisioned>;
    /** Open the resources' content as a database. */
    readonly open?: Opener<Provisioned, Handle>;
    /** Resolve a reference to where a workload on this host reaches the resource. */
    readonly resolve?: (reference: string) => string;
    /** Rewrap the rows the provider binds to its host for another host. */
    readonly rewrap?: Rewrapper<Table, Row>;
    /** Refuse writes into the resources' content while a transfer copies it. */
    readonly fence?: Fence<Provisioned>;
    /** Copy the resources' content at a point in time into a content-addressed store. */
    readonly snapshot?: Snapshotter<Provisioned>;
    /** The controllers the host runs beside the provider, such as a prune of resource content. */
    readonly controllers?: readonly Controller[];
};
```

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

`Plan.classify` reads a plan's risk, and `Plan.digest` identifies the exact steps an approval covers.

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

Kinds follow Kubernetes' custom resources, and providers follow Terraform.
Every plan step has a risk, and a plan that loses content or grants access waits for approval.

| Prior art                  | `@destack/resource`           | Difference                          |
| -------------------------- | ----------------------------- | ----------------------------------- |
| a CustomResourceDefinition | `defineKind({ provisioned })` | declared by a package               |
| a Terraform provider       | `Provider`                    | also opens, fences and snapshots    |
| `terraform plan`           | `Plan`                        | a risk per step, approved by digest |
| a Worker's `env` bindings  | `ResourceContext`             | bound per call                      |
