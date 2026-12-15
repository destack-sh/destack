# @destack/machine

Run a machine: serve the spaces placed on it with their modules (buckets, vaults, connections, messages, observability, audit), route their installations' calls and store their builds.

## Overview

`@destack/machine` is the host of Destack's spaces, like a kubelet that also stores their data and routes their calls.
You run one machine on each computer, server or Cloudflare account, and the machine serves the spaces placed on it.

1. **Machines**: serve the spaces placed on a host with a `Machine`.
2. **Spaces**: run the installations of a placed `SpacePartition`, with every call through its `Gateway`.
3. **Computers**: run a person's machine with `MachineProcess`, and their views with `ComputerDevice`.
4. **Checkouts**: register a working tree, and push the tree as it is.

For example, this is how you serve a request to a space placed on this machine.

```ts
import type { Machine } from "@destack/machine";
import type { Identifier } from "@destack/schema";

/** Serve a request to a space placed on this machine, once the machine is up. */
export async function serve(machine: Machine, spaceId: Identifier<"space">, request: Request) {
    // wait for the machine, then send the request to the space's gateway
    await machine.health.waitUp();
    const space = await machine.space(spaceId);

    return await space.fetch(request);
}
```

## Reference

### Machines

Every host runs one `Machine`: a person's computer, a server, or Cloudflare.
On Cloudflare, a `PartitionObject` runs each partition.

```ts
import type { Machine } from "@destack/machine";

/** Read the home space of the machine's account, once the machine is enrolled. */
export async function home(machine: Machine) {
    return (await machine.isEnrolled()) ? await machine.home() : undefined;
}
```

A `Machine` serves the spaces placed on the host **once enrolled** under an account.

```ts excerpt src/machine/machine.ts
export class Machine {
    /** Whether the machine serves its spaces, and why not. */
    readonly health: Health;
    /** Serve spaces with a machine's identity, its storage and its runtimes. */
    constructor(options: MachineOptions);
    /** Enroll this machine under an account as a self-hosted machine with a new key. */
    enroll(
        accounts: ObjectClient<ObjectsOf<typeof accountPackage>>,
        universe: UniverseOrigin,
        input: Omit<SelfEnrollment, "requestId" | "kind">,
    ): Promise<MachineEnrollment>;
    /** Report whether this machine is enrolled. */
    async isEnrolled(): Promise<boolean>;
    /** Read the home of this machine's account. */
    async home(): Promise<Identifier<"space">>;
    /** Start a space once while serving, trying again after a failed start. */
    space(space: Identifier<"space">): Promise<SpacePartition>;
    /** Serve a request at the machine's own hosts, in the space of the host. */
    async serve(request: Request, voucher?: Voucher): Promise<Response>;
}
```

### Spaces

`Machine.space` returns the `SpacePartition` of a placed space, and every call to the space goes through the `Gateway`.

```ts
import type { SpacePartition } from "@destack/machine";
import { SpaceMount } from "@destack/object";
import type { Identifier } from "@destack/schema";

/** Ask whether a space partition is ready, once every installation serves its revision. */
export async function isReady(partition: SpacePartition, spaceId: Identifier<"space">) {
    const url = `${SpaceMount.url("http://127.0.0.1", spaceId)}/readyz`;

    return (await partition.fetch(new Request(url))).ok;
}
```

`SpacePartition.fetch` serves the `/livez` and `/readyz` probes; the `Gateway` serves `/mcp` (Streamable HTTP and RFC 9728 metadata) and routes every other call to the deployment that its `Destack-Version` header matches.

```ts excerpt src/space/partition.ts
export class SpacePartition {
    /** Serve a request to the space: its health's probes, else through its gateway. */
    async fetch(request: Request, voucher?: Voucher): Promise<Response>;
}
```

Home's `Origin` signs people in to the space's apps, as the authorization server of every installation.

| Path                  | What it serves                                                     |
| --------------------- | ------------------------------------------------------------------ |
| `/.destack/authorize` | a framed app's sign-in, with PKCE and the view's URL as `resource` |
| `/.destack/token`     | a mounting Home's exchange of its session for the app's (RFC 8693) |

### Computers

#### MachineProcess

On a person's computer, `MachineProcess.start` starts the machine through launchd or systemd, or uses the running machine.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { MachineProcess, START_TIMEOUT_MILLISECONDS } from "@destack/machine/computer";

/** Start this computer's machine, or reuse the running one. */
export async function startMachine(entry: string) {
    // start the machine of the current release within its deadline, and read it over loopback
    const process = MachineProcess.current(BunEnvironment.system);
    const deadline = AbortSignal.timeout(START_TIMEOUT_MILLISECONDS);
    await process.start(deadline, entry);

    return await process.loopback.computer(deadline);
}
```

#### ComputerDevice

A `ComputerDevice` opens views for the people of this computer, signed in through the machine with `ComputerDevice.signIn`.
`ComputerDevice.url` addresses a view at its installation's origin, and `ComputerDevice.launch` opens the view with the person's grant.

```ts
import { ComputerDevice } from "@destack/machine/device";
import type { Identifier } from "@destack/schema";

/** Open the notes app's home view as a signed-in person. */
export async function openNotes(loginId: Identifier<"login">) {
    // call as the person, and open the view at its origin
    const device = await ComputerDevice.current(BunEnvironment.system);
    const session = await device.session(loginId);
    const { url } = await device.url(session, "@example/home/notes/home");

    return url;
}
```

#### Formats

A machine writes two files in its directory, and a `destack` command or a machine of another release reads them by their [format](../schema#format).

| Format                     | Declared as       | What it covers                                       | What another number does                                        |
| -------------------------- | ----------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| `destack.machine.endpoint` | `ENDPOINT_FORMAT` | `machine.json`, the loopback endpoint of the process | the reader refuses with `the local machine endpoint is invalid` |
| `destack.machine.device`   | `DEVICE_FORMAT`   | `device.json`, the identity of the device            | the reader refuses with `device identity is invalid`            |

### Checkouts

A developer's working tree is a `checkout`: `checkout.create` registers the tree once, and `checkout.push` commits the tree as it is to `refs/checkouts/<id>`.

```ts
import type { GitAuthor } from "@destack/git";
import type machinePackage from "@destack/machine/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Lease } from "@destack/resource";
import type { Identifier } from "@destack/schema";

/** Register a working tree, and push it as it is. */
export async function pushSite(
    client: ObjectClient<ObjectsOf<typeof machinePackage>>,
    machineId: Identifier<"machine">,
    lease: Lease,
    author: GitAuthor,
) {
    const checkout = await client.checkout.create({
        machineId,
        directory: "/work/site",
        source: { kind: "existing" },
    });

    return await client.checkout.push({
        machineId,
        id: checkout.id,
        lease,
        of: "tree",
        author,
    }); // { commit, reference }
}
```

## Examples

### Play a scenario on a computer

`TestWorld` runs a universe, its computers and its people in one simulation, and plays a scenario's steps in the owner's home.

```ts
import { user } from "@destack/account/object";
import { t } from "@destack/locale";
import { machineInteraction } from "@destack/machine/scenario";
import { TestWorld } from "@destack/machine/test";
import { defineScenario } from "@destack/scenario";
import { Driver } from "@destack/test/scenario";

// sign the owner in on the home computer
export const userSignIn = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "signIn",
    description: t`Sign the owner in on the home computer.`,
    when: [{ signIn: "owner@example.test" }],
});

// play it, then run a minute
await using world = await Driver.start(userSignIn, TestWorld);
await world.act({ wait: 60_000 });
```

## Comparison

### Kubernetes kubelet

A kubelet runs the pods the scheduler binds to its node; a `Machine` runs the spaces the universe assigns to it.
A `Machine` also stores the data of its spaces and routes their calls, so one machine does the work of a node, its volumes and its ingress.

| Kubernetes                 | `@destack/machine` | Difference                                        |
| -------------------------- | ------------------ | ------------------------------------------------- |
| node                       | `Machine`          | also a person's computer, or Cloudflare           |
| pod                        | `SpacePartition`   | every installation of a space, in one process     |
| binding of a pod to a node | `assignment`       |                                                   |
| node registration          | `Machine.enroll`   | under an account, with a new key                  |
| `kubectl drain`            | `Machine.drain`    | closes the spaces instead of moving them          |
| readiness probe            | `/readyz`          | ready once every installation serves its revision |
| persistent volume          | `SpaceStorage`     |                                                   |
| Service and ingress        | `Gateway`          | routes by the `Destack-Version` header            |
