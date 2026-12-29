import { WorkloadPath } from "@destack/package";
import { Bearer } from "@destack/access/token";
import {
    BearerProtocol,
    type Environment,
    type RelaySocket,
    REQUEST_TIMEOUT_MILLISECONDS,
    WebSocketClosure,
    WebSocketMessage,
    WebSocketUpgrade,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { CallError, CallFrame } from "@destack/object";
import {
    type SocketHost,
    SOCKET_HEADER,
    SOCKET_INSTANCE_HEADER,
    SocketAcceptance,
    SocketMessage,
} from "@destack/object/workload";
import { Identifier, present, schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../error/index.ts";

/** The most that waits for a client before its other end pauses: one message at the size limit. */
const WAITING_BYTES = 1024 * 1024;

/** A client's socket and the one opened for it at another origin. */
interface Bridge {
    /** The socket opened at the other origin. */
    readonly opened: RelaySocket;
    /** How the client's text frames are signed, absent for unsigned frames. */
    readonly sign: ((frame: string) => Promise<string>) | undefined;
    /** Start relaying to the client's socket, once the host opened it. */
    readonly start: () => void;
}

/** The WebSockets a machine forwards to other origins, each paired with one it opened there. */
export class SocketBridge {
    /** The bridges by id, each until either end closed. */
    readonly #bridges = new Map<string, Bridge>();
    /** The host keeping the clients' sockets. */
    readonly #host: Pick<SocketHost, "answer">;
    /** The network the sockets open through, and the randomness naming the bridges. */
    readonly #environment: Environment;

    /** Bridge sockets kept at a host, opening the other ends through an environment's network. */
    constructor(host: Pick<SocketHost, "answer">, environment: Environment) {
        this.#host = host;
        this.#environment = environment;
    }

    /** Report whether an instance a host keeps sockets under is a bridge. */
    static is(instance: string): boolean {
        return schema.identifier("bridge").safeParse(instance).success;
    }

    /** Address a bridge's client socket at the host. */
    static #url(id: string): string {
        return `http://bridge${WorkloadPath.socket}/${encodeURIComponent(id)}`;
    }

    /** Open an upgrade's socket at its origin, answering once it opens, signing client frames. */
    async forward(upgrade: Request, sign?: (frame: string) => Promise<string>): Promise<Response> {
        // offer the upgrade's subprotocols and its bearer token, which a socket cannot send as a header
        const offered = present(
            WebSocketUpgrade.of(upgrade),
            "the forwarded WebSocket upgrade",
        ).protocols;
        const token = Bearer.token(upgrade.headers.get("authorization"));
        const protocols = [
            ...offered,
            ...(token === undefined ? [] : [BearerProtocol.write(token)]),
        ];

        // open it at the origin with the upgrade's other headers, such as its Forwarded host and Origin
        const headers = new Headers(upgrade.headers);
        headers.delete("authorization");
        headers.delete("sec-websocket-protocol");
        if (protocols.length > 0) {
            headers.set("sec-websocket-protocol", protocols.join(", "));
        }
        const target = upgrade.url.replace(/^http/u, "ws");
        const opened = this.#environment.network.forward(
            new Request(upgrade.url, { headers }),
            target,
        );

        // relay the other end's messages and close in order, once the client's socket opened
        const id = Identifier.create("bridge", this.#environment);
        const url = SocketBridge.#url(id);
        const { promise: started, resolve: start } = Promise.withResolvers<void>();
        let relaying = started;
        let waiting = 0;
        const deliver = (request: RequestInit, size: number) => {
            // pause the other end while too much waits for the client
            waiting += size;
            if (waiting > WAITING_BYTES) {
                opened.pause();
            }

            // deliver after the earlier events, reporting a failed relay
            relaying = relaying
                .then(async () => {
                    await this.#host.answer(id, new Request(url, request));
                })
                .catch((error: unknown) => {
                    CallError.report(error, this.#environment.telemetry);
                })
                .then(() => {
                    // resume the other end at half the limit
                    waiting -= size;
                    if (opened.isPaused && waiting <= WAITING_BYTES / 2) {
                        opened.resume();
                    }

                    // forget the bridge once its close arrived
                    if (request.method === "DELETE") {
                        this.#bridges.delete(id);
                    }
                });
        };
        opened.addEventListener("message", (event) => {
            const message = WebSocketMessage.of(event.data);
            deliver(SocketMessage.request(message), message.length);
        });
        opened.addEventListener("close", (event) => {
            deliver(SocketMessage.close(event.code, event.reason), 0);
        });

        // record the failure the runtime reports before a close, such as a refused handshake
        let failure: ErrorEvent | undefined;
        opened.addEventListener(
            "error",
            (event) => {
                failure = event instanceof ErrorEvent ? event : undefined;
            },
            { once: true },
        );

        // answer once it opens, refusing one that closes first
        const ended = await new Promise<"open" | CloseEvent>((resolve) => {
            opened.addEventListener("open", () => resolve("open"), { once: true });
            opened.addEventListener("close", (event) => resolve(event), { once: true });
        });
        if (ended !== "open") {
            // record the header bytes sent and the largest header, which a refused handshake may cite
            const sizes = [...headers].map(
                ([name, value]) => [name, name.length + value.length] as const,
            );
            const headersSize = sizes.reduce((sum, [, size]) => sum + size, 0);
            const largest = sizes.toSorted((left, right) => right[1] - left[1]).at(0);
            const refusal = Failure.find(failure?.error);
            TelemetryScope.of(import.meta.destack.package, this.#environment.telemetry).log.warn(
                "destack.bridge.refused",
                {
                    "url.full": target,
                    "destack.websocket.close.code": ended.code,
                    ...(refusal === undefined ? {} : Failure.attributes(refusal)),
                    "destack.bridge.headers.size": headersSize,
                    ...(largest === undefined
                        ? {}
                        : {
                              "destack.bridge.header.largest": largest[0],
                              "destack.bridge.header.largest.size": largest[1],
                          }),
                },
            );

            // refuse as the other origin did
            if (refusal !== undefined) {
                return CallError.response(Failure.error(refusal), this.#environment.telemetry);
            }

            // refuse one that never answered with the code, reason and the runtime's failure
            const closed = `closed with ${ended.code} '${ended.reason}'`;
            const closeDetail = failure === undefined ? closed : `${closed}: '${failure.message}'`;

            return CallError.response(
                MachineError.of(
                    "TARGET_UNREACHABLE",
                    `could not open a socket to '${target}': ${closeDetail}`,
                ),
                this.#environment.telemetry,
            );
        }

        // bridge the client's socket, or close the other end once the upgrade's time passed
        const { clock } = this.#environment;
        const abandoned = clock.setTimeout(() => {
            this.#bridges.delete(id);
            opened.close(WebSocketClosure.normal, "the client's socket never opened");
        }, REQUEST_TIMEOUT_MILLISECONDS);
        this.#bridges.set(id, {
            opened,
            sign,
            start: () => {
                clock.clearTimeout(abandoned);
                start();
            },
        });

        // accept the client's socket with the subprotocol the other end chose
        const acceptance = SocketAcceptance.parse({
            id,
            attachment: {},
            ...(opened.protocol === "" ? {} : { protocol: opened.protocol }),
        });

        return new Response(null, {
            headers: {
                [SOCKET_HEADER]: JSON.stringify(acceptance),
                [SOCKET_INSTANCE_HEADER]: id,
            },
        });
    }

    /** Pass a client socket's message or close on to the other end of its bridge. */
    async receive(instance: string, request: Request): Promise<void> {
        // drop an event of a bridge that ended, as a closed WebSocket drops sends
        const bridge = this.#bridges.get(instance);
        if (bridge === undefined) {
            await request.body?.cancel();
        }
        // relay to the client's socket once the host opened it
        else if (request.method === "PUT") {
            await request.body?.cancel();
            bridge.start();
        }
        // close the other end with the code and reason the client closed with
        else if (request.method === "DELETE") {
            this.#bridges.delete(instance);
            const closed = await SocketMessage.closed(request);
            bridge.opened.close(closed?.code, closed?.reason);
        }
        // send the message on, signing a text frame as its bridge asks
        else {
            const message = await SocketMessage.read(request);
            const { opened, sign } = bridge;
            if (sign === undefined || typeof message !== "string") {
                opened.send(message);

                return;
            }

            // answer a refused call with a credential of its own, leaving the socket to the others
            try {
                opened.send(await sign(message));
            } catch (error) {
                const call = CallFrame.request(message, SocketBridge.#url(instance));
                if (call?.headers.has("authorization") !== true) {
                    throw error;
                }
                const refused = CallError.report(error, this.#environment.telemetry);
                const answer = SocketMessage.request(await CallFrame.refuse(message, refused));
                await this.#host.answer(instance, new Request(SocketBridge.#url(instance), answer));
            }
        }
    }
}
