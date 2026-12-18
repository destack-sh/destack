# @destack/tunnel

Tunnel HTTP requests over one WebSocket session between a machine and a relay.

## Overview

`@destack/tunnel` is the connection between a relay and a machine, like yamux over a WebSocket.
You dial a relay from the machine, and the relay forwards HTTP requests over the one connection.

1. **Clients**: open, probe and renew a machine's tunnel with `TunnelClient`.
2. **Sessions**: multiplex HTTP exchanges over one connection with `Session`.
3. **Frames**: encode a `Session` as binary `Frame`s.

For example, this is how you serve a machine's requests through the relay of its region.

```ts
import type { ClientSocket, Environment } from "@destack/environment";
import type { PackageId } from "@destack/package";
import type { Identifier } from "@destack/schema";
import { TunnelClient } from "@destack/tunnel";

declare const machineId: Identifier<"machine">;
declare const environment: Environment;
declare function token(audience: PackageId): Promise<string>;
declare function serve(request: Request): Promise<Response>;
declare function websocket(upgrade: Request): ClientSocket;

// dial the relay, and wait until the tunnel is open
const tunnel = TunnelClient.open({
    url: async () => "https://relay.eu.destack.space/tunnel",
    machineId,
    token,
    fetch: serve,
    websocket,
    renewed: ({ name }) => console.log(`serving ${name}`),
    changed: (status) => console.log(status),
    environment,
});
await tunnel.opened();
```

## Reference

### Clients

A machine without an open port runs one `TunnelClient` to serve requests through the relay of its region.
`TunnelClient.open` dials the relay, and `TunnelClient.close` ends the tunnel.

```ts excerpt src/client/client.ts
export interface TunnelClientOptions {
    /** Read the relay's tunnel URL before each dial, ending in `/tunnel`. */
    readonly url: () => Promise<string>;
    /** The machine, which also seeds the jitter of the backoff. */
    readonly machineId: Identifier<"machine">;
    /** Read the machine's access token for the relay's package. */
    readonly token: (audience: PackageId) => Promise<string>;
    /** Serve a request the relay forwards (a thrown error becomes a 502). */
    readonly fetch: (request: Request) => Promise<Response>;
    /** Open a socket in the machine for an upgrade the relay forwards. */
    readonly websocket: (upgrade: Request) => ClientSocket;
    /** Receive each `Renewal` and the relay's URL. */
    readonly renewed: (renewal: Renewal, url: string) => void;
    /** Receive each `TunnelStatus` until `TunnelClient.close`. */
    readonly changed: (status: TunnelStatus) => void;
    /** The interval of the liveness probe in milliseconds, 15 seconds by default. */
    readonly heartbeat?: number;
    /** The backoff between dials, 0.5 to 30 seconds by default. */
    readonly retry?: Partial<RetryPolicy>;
    /** The clock, network and telemetry of the tunnel. */
    readonly environment: Environment;
}
```

After a drop, `TunnelClient` dials again with a jittered backoff of 0.5 to 30 seconds.
Each dial runs these steps, and after the handshake everything runs over one WebSocket.

| Step                                         | Content                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET` the protected resource (RFC 9728)      | the relay's `resource`: the package the token is for                                           |
| WebSocket to the tunnel URL                  | the subprotocols `destack.tunnel.session.<number>` and `destack.bearer.<token in base64url>`   |
| text messages `ping` and `pong`              | the machine's liveness probe each `heartbeat`, and the relay's reply                           |
| `PUT` to the tunnel URL on a stream          | a renewal at 80% of the token's lifetime, returning the new `name` and `lapsesAt` to `renewed` |
| binary messages                              | the frames of the `Session`                                                                    |
| a stream with a WebSocket upgrade as request | the socket's messages as unmasked RFC 6455 frames (RFC 8441)                                   |

#### Formats

The machine offers the [format](../schema#format) of the tunnel as a subprotocol; the relay selects the format or refuses the upgrade.

| Format                   | Declared as      | What it covers                                                           | What another number does                       |
| ------------------------ | ---------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| `destack.tunnel.session` | `SESSION_FORMAT` | the frames, the heads, the liveness texts, the renewal and the handshake | the relay refuses with `tunnel is unavailable` |

### Sessions

Both ends of a tunnel run a `Session`, which runs many HTTP exchanges over the one WebSocket; `accept` receives each stream the peer opens.
The `"client"` opens **odd** streams and the `"server"` even ones, up to `MAX_STREAMS` (1000) each way.

```ts excerpt src/session/session.ts
export class Session {
    /** Open a session over a transport, as the side that dialed or accepted the transport. */
    constructor(transport: Transport, role: SessionRole, options: SessionOptions);
    /** Take one message from the transport, and end the session on a broken frame. */
    receive(message: Uint8Array): void;
    /** Forward a request to the peer over a new stream, and return the peer's response. */
    async fetch(request: Request): Promise<Response>;
    /** Open a stream with the head of a request. */
    open(head: RequestHead): Stream;
    /** Probe the peer, and resolve on the peer's reply (or reject when the session ends first). */
    ping(): Promise<void>;
    /** End the session: send `goAway` to the peer, destroy every stream and close the transport. */
    close(code: GoAwayCode = GoAwayCode.normal): void;
    /** Destroy every stream by a go-away's code, undefined for a lost transport. */
    terminate(code: GoAwayCode | undefined): void;
}
```

The relay runs the `"server"` side over the machine's WebSocket, and the machine runs the `"client"` side.

```ts
import { Session } from "@destack/tunnel";

declare const socket: WebSocket;
declare const request: Request;

// reply to the streams the machine opens with an empty response
const session = new Session(socket, "server", {
    accept: (stream) => void stream.respond(new Response(null, { status: 204 })),
});

// pass each binary message to the session, and end the session with the socket
socket.binaryType = "arraybuffer";
socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) {
        session.receive(new Uint8Array(event.data));
    }
});
socket.addEventListener("close", () => session.terminate(undefined));

// forward a request to the machine
const response = await session.fetch(request);
```

### Frames

A `Session` encodes each stream as `Frame`s, one per WebSocket message.
A `Frame` is a 10-byte header and up to 64 KiB of payload.

```text
02 00 00 00 00 00 00 00 00 07    a ping, without flags, on stream 0, with the value 7
```

The header puts the type in byte 0, the flags in byte 1, the stream in bytes 2 to 5 and a value in bytes 6 to 9, big-endian.

| Type        | Value                         | Payload                                                                                       |
| ----------- | ----------------------------- | --------------------------------------------------------------------------------------------- |
| `data`, 0   | none                          | the stream's bytes, or the head as JSON (the request's with `syn`, the response's with `ack`) |
| `window`, 1 | credit in bytes               | none                                                                                          |
| `ping`, 2   | an opaque value               | none, and the reply has `ack`                                                                 |
| `goAway`, 3 | `normal`, 0, or `protocol`, 1 | none                                                                                          |

The flags combine as bits.

| Flag     | What it does                           |
| -------- | -------------------------------------- |
| `syn`, 1 | opens a stream                         |
| `ack`, 2 | replies to a ping, or opens a response |
| `fin`, 4 | ends the sender's half of a stream     |
| `rst`, 8 | aborts a stream                        |

## Comparison

### yamux

Sessions, frames, flags, windows and go-away codes follow yamux, with one frame per WebSocket message.
A stream contains one HTTP request and its response, and `Session.fetch` takes the place of opening a yamux stream.

| yamux                        | `@destack/tunnel`         | Difference                                  |
| ---------------------------- | ------------------------- | ------------------------------------------- |
| 12-byte header               | 10-byte header            | no length or version                        |
| `SYN`, `ACK`                 | `syn`, `ack`              | with the request and response heads as JSON |
| 256 KiB initial window       | `WINDOW_BYTES`            | grows to 16 MiB                             |
| `session.Open()`, `Accept()` | `Session.fetch`, `accept` |                                             |

### Cloudflare Tunnel

Like `cloudflared`, a `TunnelClient` dials out from the machine.
The relay assigns each machine a name, such as `laptop--example.destack.computer`, in place of a public hostname you route.

| Cloudflare Tunnel | `@destack/tunnel`          | Difference                     |
| ----------------- | -------------------------- | ------------------------------ |
| `cloudflared`     | `TunnelClient`             |                                |
| tunnel token      | the machine's access token | renewed at 80% of its lifetime |
| public hostname   | `Renewal.name`             | assigned by the relay          |
