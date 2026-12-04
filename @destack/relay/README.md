# @destack/relay

Relay HTTP requests for Destack names to the machines serving them.

## Overview

`@destack/relay` is the edge of Destack's names, after Cloudflare Tunnel: name resolution, machine tunnels, and request forwarding per region.

1. **Installation**: install the relay in the platform's home of each region, and route the domains to it.
2. **Names**: read a request's host as an installation's or a machine's name.
3. **Tunnels**: accept machines' tunnels, and forward requests to them, with a `Relay`.
4. **Testing**: test a tunnel with `TestTunnelMachine`.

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
        selection: { kind: "distribution" },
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

| Host option | What it is                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `origin`    | the relay's own origin, where machines open their tunnels                                                   |
| `region`    | the region it serves                                                                                        |
| `universe`  | the universe's address, whose issuer signs machines' tunnel tokens and whose domains its names answer below |

### Names

The relay reads a request's host as one of these names, `<handle>` being the account's handle.
A tunnelled machine gets requests through its tunnel, and a published one directly with a `Forwarded` header.

| Name                                                                                                               | Routes to                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `<installation>--<space>--<handle>.destack.space`, such as `notes--work--example.destack.space`                    | the machine the space is placed at                                                                                                           |
| `<installation>--<branch>---<space>--<handle>.destack.space`, such as `notes--draft---work--example.destack.space` | the machine the space's branch is placed at                                                                                                  |
| `<digest>---<space>--<handle>.destack.space`                                                                       | the same, for a branch label over 63 characters, the digest the first 10 hexadecimal digits of the FNV-1a hash of `<installation>--<branch>` |
| `s3--<space identifier>.destack.space`                                                                             | the machine serving the space's buckets over S3                                                                                              |
| `<machine>--<handle>.destack.computer`, such as `laptop--example.destack.computer`                                 | the machine itself                                                                                                                           |

### Tunnels

A `Relay` answers `/tunnel` at its origin, and forwards every other request.
Each tunnel runs in its own partition, opened with a ten-minute `TunnelToken`.

```ts
import type { Identifier } from "@destack/schema";
import type { Relay } from "@destack/relay/server";

/** Read a machine's name while its tunnel may stay, or why it ends. */
export async function standing(relay: Relay, machineId: Identifier<"machine">) {
    return await relay.standing(machineId);
}
```

A machine keeps its tunnel while its `TunnelStanding` says it stands.

| Verb                                   | What it does                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `Relay.fetch(request)`                 | answers its tunnel's metadata, opens a machine's tunnel, or relays a request  |
| `Relay.handshake(request)`             | accepts a machine's handshake with the token it offers as a subprotocol       |
| `Relay.standing(machineId)`            | reads whether a machine stands: its name, or why its tunnel ends              |
| `Relay.isHere(endpoint)`               | tells whether an endpoint leads to a tunnel at this relay                     |
| `Relay.reconcile(machineId)`           | closes a machine's tunnel once its replica no longer keeps it here            |
| `Relay.projection()`                   | projects the tunnels here from the replica, ending each that no longer stands |
| `Relay.call(machineId, call, options)` | calls a machine's tunnel in its partition                                     |

### Testing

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

    expect(typeof answer).toBe("string");
});
```

## Comparison

### Cloudflare Tunnel

Machines open outbound tunnels to a relay, and `cloudflared` to Cloudflare's edge.

| Cloudflare Tunnel       | `@destack/relay`                    | Difference                                                                      |
| ----------------------- | ----------------------------------- | ------------------------------------------------------------------------------- |
| Cloudflare's edge       | one `Relay` per region              | Requests for a region's accounts stay in the region.                            |
| a tunnel token          | the machine's universe token        | Only an account's standing machines serve its names, renewed every ten minutes. |
| public hostnames in DNS | names from the universe's directory | A space's name follows its placement to whichever machine serves it.            |
| none                    | published endpoints                 | A managed machine gets its requests directly, without a tunnel.                 |
