# @destack/relay

Relay HTTP requests for Destack names to the machines serving them.

## Overview

`@destack/relay` is the edge of Destack's names, like Cloudflare Tunnel with a relay per region.
You reach a machine by its Destack name, through the tunnel of the machine where it has one.

1. **Installation**: install the relay in the platform's home of each region, and route the domains to it.
2. **Names**: read a request's host as an installation's or a machine's name.
3. **Tunnels**: accept machines' tunnels, and forward requests to them, with a `Relay`.

For example, this is how you install the relay in the platform's home of a region, and route the spaces' and machines' names to it.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import relayPackage from "@destack/relay/package";
import type { Identifier } from "@destack/schema";
import type installationPackage from "@destack/installation/package";

/** Install the relay in a region's home, and route both domains to it. */
export async function region(
    stack: ObjectClient<ObjectsOf<typeof installationPackage>>,
    home: Identifier<"space">,
): Promise<void> {
    // install the relay
    const relay = await stack.installation.create({
        scope: home,
        packageId: relayPackage.id,
        name: "relay",
        source: { kind: "distribution" },
        trust: "trusted",
    });

    // route both domains to its names mount
    for (const hostname of ["*.destack.space", "*.destack.computer"]) {
        await stack.route.create({
            spaceId: home,
            hostname,
            path: "/",
            match: "prefix",
            installation: { id: relay.id },
            rules: [{ entry: { kind: "mount", mount: "names" } }],
        });
    }
}
```

## Reference

### Installation

The managed machine of each region hosts the relay as a `RelayHost`, which gives it the relay's `origin`, `region` and `universe`.
`RelayHostOptions` also takes the machine's principal, publisher and environment.

```ts excerpt src/server/hosting.ts
/** What a machine hosts its region's relay with, on every runtime. */
export interface RelayHostOptions {
    /** The relay's origin, its region's, where self-hosted machines open their tunnels. */
    readonly origin: string;
    /** The region the machine serves. */
    readonly region: RegionCode;
    /** The universe the relay's names resolve in. */
    readonly universe: UniverseOrigin;
    /** The machine hosting the relay. */
    readonly principal: Subject;
    /** The universe's publisher of the rows the relay follows, the machine's own. */
    readonly publisher: (scope: string) => Publisher;
    /** Call the root, or the tunnel of a call's partition, where the runtime runs it. */
    readonly tunnels: Fetch;
    /** Send a request to another origin as it is, a WebSocket upgrade as a socket. */
    readonly send: (request: Request, options?: FetchOptions) => Promise<Response>;
    /** The machine's environment. */
    readonly environment: Environment;
}
```

### Names

The relay reads a request's host as one of these names, where `<handle>` is the account's handle.
A tunnelled machine gets requests through its tunnel, and a published one directly with a `Forwarded` header.

| Name                                                                                                               | Routes to                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `<installation>--<space>--<handle>.destack.space`, such as `notes--work--example.destack.space`                    | the machine the space is placed at                                                                                            |
| `<installation>--<branch>---<space>--<handle>.destack.space`, such as `notes--draft---work--example.destack.space` | the machine the space's branch is placed at                                                                                   |
| `<digest>---<space>--<handle>.destack.space`                                                                       | a branch with a label over 63 characters, by the first 10 hexadecimal digits of the FNV-1a hash of `<installation>--<branch>` |
| `s3--<space identifier>.destack.space`                                                                             | the machine serving the space's buckets over S3                                                                               |
| `<machine>--<handle>.destack.computer`, such as `laptop--example.destack.computer`                                 | the machine itself                                                                                                            |

### Tunnels

A `Relay` serves `/tunnel` at its origin, and forwards every other request.
Each tunnel runs in its own partition, opened with a ten-minute `TunnelToken`.

```ts
import type { Identifier } from "@destack/schema";
import type { Relay } from "@destack/relay/server";

/** Read the name of a machine whose tunnel stays, or why its tunnel ends. */
export async function standing(relay: Relay, machineId: Identifier<"machine">) {
    return await relay.standing(machineId);
}
```

The tunnel of a machine stays while its `TunnelStanding` has a name.

```ts excerpt src/server/relay.ts
/** The edge of Destack's names. */
export class Relay {
    /** Return its tunnel's metadata, open a machine's tunnel, and relay every other request. */
    async fetch(request: Request): Promise<Response>;
    /** Accept a machine's opening handshake with the token it offers as a WebSocket subprotocol. */
    async handshake(request: Request): Promise<Handshake>;
    /** Read whether a machine stands with a standing key: its name, or why its tunnel ends. */
    async standing(machineId: Identifier<"machine">): Promise<TunnelStanding>;
    /** Report whether an endpoint leads to a tunnel at this relay. */
    isHere(published: Pick<Endpoint, "relay">): boolean;
    /** Close a machine's tunnel here once its replica no longer keeps it here. */
    async reconcile(machineId: Identifier<"machine">): Promise<void>;
    /** Project the tunnels here from the replica, ending each one that no longer stands. */
    projection(): Projection;
    /** Call a machine's tunnel in its partition through the relay installation itself. */
    call(
        machineId: Identifier<"machine">,
        call: TunnelCall,
        options: RequestInit,
    ): Promise<Response>;
}
```

## Examples

### Test a tunnel

`TestTunnelMachine` runs a machine with relays and tunnels in a simulated universe.

```ts
import { TestTunnelMachine } from "@destack/relay/test";
import { expect, test } from "@destack/test";

test("reach a space's app through the computer's tunnel", async () => {
    // start a relay, and open the machine's tunnel
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    // request the notes app's root through the relay
    const answer = await computer.request(relay, computer.notes, "/");

    expect(answer).toBe("hello GET /");
});
```

## Comparison

### Cloudflare Tunnel

Machines open outbound tunnels to a relay, like `cloudflared` to Cloudflare's edge, and a relay serves one region.

| Cloudflare Tunnel       | `@destack/relay`                    | Difference                                |
| ----------------------- | ----------------------------------- | ----------------------------------------- |
| Cloudflare's edge       | one `Relay` per region              | requests stay in the region               |
| a tunnel token          | the machine's universe token        | renewed every ten minutes                 |
| public hostnames in DNS | names from the universe's directory | names follow the placement                |
| none                    | published endpoints                 | requests reach a managed machine directly |
