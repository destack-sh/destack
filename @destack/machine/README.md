# @destack/machine

Run a machine: serve the spaces placed on it with their modules (buckets, vaults, connections, messages, observability, audit), route their installations' calls and keep their builds.

## Overview

`@destack/machine` is the host of Destack's spaces, after a kubelet: machines on computers, servers and Cloudflare, serving the spaces placed on them.

1. **Machines**: serve the spaces placed on a host with a `Machine`.
2. **Spaces**: run a placed `Space`'s installations, with every call through its `Gateway`.
3. **Computers**: run a person's machine with `MachineProcess`, and their views with `ComputerDevice`.
4. **Checkouts**: register a working tree, and push it as it is.
5. **Testing**: run a universe, its computers and its people in one simulated `TestWorld`.

For example, this is how you answer a request to a space placed on this machine.

```ts
import type { Machine } from "@destack/machine";
import type { Identifier } from "@destack/schema";

/** Answer a request to a space placed on this machine, once the machine is up. */
export async function answer(machine: Machine, spaceId: Identifier<"space">, request: Request) {
    // wait for the machine, then hand the request to the space's gateway
    await machine.health.waitUp();
    const space = await machine.space(spaceId);

    return await space.fetch(request);
}
```

## Reference

### Machines

`new Machine(options)` serves spaces with a machine's identity, storage and runtimes.

```ts
import type { Machine } from "@destack/machine";

/** Enroll the machine once, then read its account's home space. */
export async function home(machine: Machine) {
    return (await machine.isEnrolled()) ? await machine.home() : undefined;
}
```

On Cloudflare, a `PartitionObject` runs each partition of a machine.

| Verb                              | What it does                                        |
| --------------------------------- | --------------------------------------------------- |
| `Machine.enroll(…)`               | enrolls the machine under an account with a new key |
| `Machine.isEnrolled()`            | tells whether the machine is enrolled               |
| `Machine.space(id)`               | starts or reads a placed space                      |
| `Machine.serve(request, voucher)` | answers a request to any space here                 |
| `Machine.home()`                  | reads the home space of the machine's account       |
| `Machine.health.waitUp()`         | waits until the machine serves                      |
| `Machine.readiness()`             | tells whether every started space serves            |
| `Machine.convergence()`           | tells whether every space serves each revision      |

### Spaces

`Space.fetch(request)` answers the `/livez`, `/readyz` and `/convergez` probes, else hands a request to the `Gateway`.
The gateway routes each call to the deployment whose `Destack-Version` header matches.

```ts
import type { Space } from "@destack/machine";
import { SpaceMount } from "@destack/object";
import type { Identifier } from "@destack/schema";

/** Ask whether a space converged, once every installation serves its revision. */
export async function isConverged(space: Space, spaceId: Identifier<"space">) {
    const url = `${SpaceMount.url("http://127.0.0.1", spaceId)}/convergez`;

    return (await space.fetch(new Request(url))).ok;
}
```

### Computers

#### MachineProcess

`MachineProcess.start` starts the machine through launchd or systemd, and reuses a running one.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { MachineProcess } from "@destack/machine/computer";

/** Start this computer's machine, or reuse the running one. */
export async function startMachine(entry: string) {
    // start the machine of the current release, and read it over loopback
    const process = MachineProcess.current(BunEnvironment.system);
    await process.start(entry);

    return await process.loopback.computer();
}
```

#### ComputerDevice

A `ComputerDevice` is this computer's people, signed in through the machine with `ComputerDevice.signIn`.
`ComputerDevice.url` addresses a view at its installation's origin, and `ComputerDevice.launch` opens it there under the person's grant.

```ts
import { BunEnvironment } from "@destack/environment/bun";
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

`checkout.create` registers a working tree at its root once, and `checkout.push` commits it as it is to `refs/checkouts/<id>`.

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

### Testing

A `TestWorld` acts out a scenario's steps in the owner's home.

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

A machine converges the spaces placed on it.

| kubelet  | `Machine`     | Difference                                                       |
| -------- | ------------- | ---------------------------------------------------------------- |
| pods     | placed spaces | A space runs its installations in one process over one database. |
| a node   | a machine     | Also a person's computer, or Cloudflare.                         |
| services | the gateway   | Routes by deployment version.                                    |
