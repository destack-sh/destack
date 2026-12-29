import { WorkloadPath } from "@destack/package";
import { Bearer } from "@destack/access/token";
import {
    BearerProtocol,
    type ClientSocket,
    type Environment,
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

/** The WebSockets a machine forwards to other origins, each paired with one it opened there. */
export class SocketBridge {
    /** The sockets opened at the other origins, by the bridge each client's socket is under. */
    readonly #opened = new Map<string, ClientSocket>();
    /** How each bridge signs its client's text frames, by bridge, absent for unsigned frames. */
    readonly #signing = new Map<string, (frame: string) => Promise<string>>();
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

        // relay the other end's messages and close to the client's socket in order, reporting a failed relay
        const id = Identifier.create("bridge", this.#environment);
        const url = SocketBridge.#url(id);
        let relaying = Promise.resolve();
        const deliver = (request: RequestInit) => {
            relaying = relaying
                .then(async () => {
                    await this.#host.answer(id, new Request(url, request));
                })
                .catch((error: unknown) => {
                    CallError.report(error, this.#environment.telemetry);
                });
        };
        opened.addEventListener("message", (event) =>
            deliver(SocketMessage.request(WebSocketMessage.of(event.data))),
        );
        opened.addEventListener("close", (event) => {
            this.#opened.delete(id);
            this.#signing.delete(id);
            deliver(SocketMessage.close(event.code, event.reason));
        });
        this.#opened.set(id, opened);
        if (sign !== undefined) {
            this.#signing.set(id, sign);
        }

        // accept the client's socket under the bridge, with the subprotocol the other end chose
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
        // drop an event of a bridge whose other end closed, as a closed WebSocket drops sends, and the host's opening
        const opened = this.#opened.get(instance);
        if (opened === undefined || request.method === "PUT") {
            await request.body?.cancel();
        }
        // close the other end with the code and reason the client closed with
        else if (request.method === "DELETE") {
            this.#opened.delete(instance);
            this.#signing.delete(instance);
            const closed = await SocketMessage.closed(request);
            opened.close(closed?.code, closed?.reason);
        }
        // send the message on, signing a text frame as its bridge asks
        else {
            const message = await SocketMessage.read(request);
            const sign = this.#signing.get(instance);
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
