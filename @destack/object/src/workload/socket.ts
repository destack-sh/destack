import { WorkloadPath } from "@destack/package";
import { Failure } from "@destack/error";
import { present, schema, type JsonValue } from "@destack/schema";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/error.ts";
import {
    type Environment,
    MemoryWebSocket,
    type Network,
    REFUSAL_PROTOCOL,
    type ServerSocket,
    type ServerSocketHandler,
    type ServerUpgrade,
    WebSocketClosure,
    WebSocketUpgrade,
} from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

import type { Fetch } from "../declare/fetch.ts";
import { SLEEP_RESTART_REASON } from "../replica/connection.ts";
import { CallFrame } from "../replica/frame.ts";
import type { Voucher } from "../server/http.ts";

/** The header with a host socket beside its event. */
export const SOCKET_HEADER = "Destack-Socket";

/** The header that identifies the instance that accepted an upgrade. */
export const SOCKET_INSTANCE_HEADER = "Destack-Socket-Instance";

/** The most bytes in one WebSocket message: 1 MiB. */
const MESSAGE_BYTES = 1024 * 1024;

/** An instance's refusal of a socket event. */
const RefusalBody = schema.looseObject({ message: schema.string(), reason: schema.string() });

/** The content type of a text message between a host and an instance. */
const TEXT_TYPE = "text/plain;charset=utf-8";

/** The status of an upgrade's answer that switches to the WebSocket (RFC 6455 4.2.2). */
const SWITCHING_STATUS = 101;

/** The reason that closes a vouched socket whose session ended. */
const SESSION_ENDED = "the session no longer vouches: open anew";

/** A host socket as a host describes it: its identifier and the value stored beside it. */
export const SocketDescription = schema.object({
    /** The socket's identifier, unique among the instance's host sockets. */
    id: schema.string().min(1),
    /** The value the instance stored beside the socket when it accepted it. */
    attachment: schema.json(),
});
/** A host socket as a host describes it. */
export type SocketDescription = schema.Infer<typeof SocketDescription>;

/** An instance's acceptance of a WebSocket upgrade. */
export const SocketAcceptance = schema.object({
    /** The socket's identifier, the instance's pick, unique among its host sockets. */
    id: schema.string().min(1),
    /** The value stored beside the socket. */
    attachment: schema.json(),
    /** The subprotocol the upgrade answers with, among those the client offered. */
    protocol: schema.string().min(1).exactOptional(),
    /** A text message and the answer the host sends to it, such as a liveness ping. */
    respond: schema
        .object({
            /** The message. */
            request: schema.string().min(1),
            /** The answer. */
            response: schema.string().min(1),
        })
        .exactOptional(),
});
/** An instance's acceptance of a WebSocket upgrade. */
export type SocketAcceptance = schema.Infer<typeof SocketAcceptance>;

/** One WebSocket a host keeps for an instance. */
export interface Socket {
    /** The socket's identifier. */
    readonly id: string;
    /** The value the instance stored beside the socket. */
    readonly attachment: JsonValue;
    /** Send one text or binary message in order, settling once the client's socket buffered it. */
    readonly send: (message: string | Uint8Array<ArrayBuffer>) => Promise<void>;
    /** Close the socket with a code and a reason, which its client reads. */
    readonly close: (code: number, reason: string) => void;
}

/** What a workload does with its host sockets' messages and closes. */
export interface SocketHandler {
    /** Take a socket once its host keeps it, before its messages, and after the host rebuilt it. */
    readonly open?: (socket: Socket) => Promise<void>;
    /** Take one text or binary message a host socket received. */
    readonly message: (socket: Socket, message: string | Uint8Array<ArrayBuffer>) => Promise<void>;
    /** Take the close of a host socket with its code. */
    readonly close: (socket: Socket, code: number) => Promise<void>;
}

/** Where an instance connects to the sockets its host keeps. */
export interface SocketEndpoint {
    /** The URL of the host sockets. */
    readonly url: string;
    /** Send a request to the host. */
    readonly fetch: Fetch;
}

/** How an instance proves itself to the host keeping its sockets. */
export type SocketProof =
    | {
          /** The secret of an instance in another process. */
          readonly secret: string;
      }
    | {
          /** The name of an instance in the host's own process, which the host trusts. */
          readonly instance: string;
      };

/** A host in this process, delivering socket operations without HTTP requests. */
interface DirectSocketHost {
    /** List the instance's host sockets. */
    readonly list: () => SocketDescription[];
    /** Send a message to a host socket. */
    readonly send: (id: string, message: string | Uint8Array<ArrayBuffer>) => Promise<void>;
    /** Close a host socket with a code and a reason. */
    readonly close: (id: string, code: number, reason: string) => void;
    /** Replace the value stored beside a host socket. */
    readonly attach: (id: string, attachment: JsonValue) => void;
}

/** Where a host keeps an instance's host sockets: over HTTP or directly in this process. */
type SocketTarget = SocketEndpoint | DirectSocketHost;

/** The WebSockets a host keeps for an instance. */
export class Sockets {
    /** Where the host keeps the sockets. */
    readonly #host: SocketTarget;
    /** How the instance proves itself to its host. */
    readonly #proof: SocketProof;
    /** The instruments capturing a failed send or close that no caller awaits. */
    readonly #instruments: TelemetryScope;
    /** The last send or close of each socket, which the next one follows. */
    readonly #pending = new Map<string, Promise<void>>();

    /** Connect to an instance's sockets at a host as its instance proves itself. */
    constructor(host: SocketTarget, proof: SocketProof, telemetry: Environment["telemetry"]) {
        // take the host, the proof and the instruments
        this.#host = host;
        this.#proof = proof;
        this.#instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** Answer a WebSocket upgrade by accepting it, naming an in-process instance beside it. */
    accept(acceptance: SocketAcceptance): Response {
        const accepted = JSON.stringify(SocketAcceptance.parse(acceptance));
        const proof = this.#proof;

        return new Response(null, {
            headers:
                "instance" in proof
                    ? { [SOCKET_HEADER]: accepted, [SOCKET_INSTANCE_HEADER]: proof.instance }
                    : { [SOCKET_HEADER]: accepted },
        });
    }

    /** List the host sockets with their stored values. */
    async list(): Promise<readonly Socket[]> {
        // read the descriptions directly from an in-process host
        if (!("fetch" in this.#host)) {
            return this.#host.list().map((description) => this.socket(description));
        }

        // read the descriptions the host stores
        const response = await this.#host.fetch(
            new Request(this.#host.url, { headers: this.#headers() }),
        );
        if (!response.ok) {
            throw ObjectError.peer(
                "HOST",
                response.status,
                `could not list host sockets on the host: status ${response.status}`,
            );
        }

        return schema
            .array(SocketDescription)
            .parse(await response.json())
            .map((description) => this.socket(description));
    }

    /** Address a host socket the host describes. */
    socket(description: SocketDescription): Socket {
        // send and close directly on an in-process host
        const host = this.#host;
        if (!("fetch" in host)) {
            return {
                ...description,
                send: async (message) =>
                    this.#enqueue(description.id, () => host.send(description.id, message)),
                close: (code, reason) =>
                    void this.#enqueue(description.id, async () =>
                        host.close(description.id, code, reason),
                    ),
            };
        }

        // send and close over HTTP otherwise
        const url = `${host.url}/${encodeURIComponent(description.id)}`;

        return {
            ...description,
            send: async (message) =>
                this.#sendHttp(host, description.id, SocketMessage.request(message), url),
            close: (code, reason) =>
                void this.#sendHttp(host, description.id, SocketMessage.close(code, reason), url),
        };
    }

    /** Replace the value stored beside a socket, in order with its sends, as a renewal does. */
    attach(id: string, attachment: JsonValue): void {
        // attach directly on an in-process host
        const host = this.#host;
        if (!("fetch" in host)) {
            this.#enqueue(id, async () => host.attach(id, attachment)).catch(reportError);

            return;
        }

        // attach over HTTP otherwise
        const url = `${host.url}/${encodeURIComponent(id)}`;
        const body = JSON.stringify(attachment);
        this.#sendHttp(host, id, { method: "PUT", body }, url).catch(reportError);
    }

    /** Hand a handler a socket event the host delivered, settling once its sends arrived. */
    async receive(request: Request, handler: SocketHandler): Promise<void> {
        // read the socket the host describes
        const header = request.headers.get(SOCKET_HEADER);
        const description = SocketDescription.parse(JSON.parse(header ?? "null"));
        const socket = this.socket(description);

        // hand over its opening, its close or its message
        if (request.method === "PUT") {
            await handler.open?.(socket);
        } else if (request.method === "DELETE") {
            const closed = await SocketMessage.closed(request);
            await handler.close(socket, closed?.code ?? WebSocketClosure.noStatus);
        } else {
            await handler.message(socket, await SocketMessage.read(request));
        }

        // settle once the sends the event caused arrived at the host
        await this.settled(description.id);
    }

    /** Wait until a socket's sends and closes so far settled. */
    async settled(id: string): Promise<void> {
        await this.#pending.get(id);
    }

    /** Send an HTTP socket request in order after earlier operations on the socket. */
    #sendHttp(host: SocketEndpoint, id: string, request: RequestInit, url: string): Promise<void> {
        return this.#enqueue(id, async () => {
            // prove the instance to its host, and refuse a send the host refused
            const headers = new Headers(request.headers);
            for (const [name, value] of Object.entries(this.#headers())) {
                headers.set(name, value);
            }
            const response = await host.fetch(new Request(url, { ...request, headers }));
            await response.arrayBuffer();
            if (!response.ok) {
                throw ObjectError.peer(
                    "HOST",
                    response.status,
                    `could not '${request.method}' a host socket on the host: status ${response.status}`,
                );
            }
        });
    }

    /** Run a socket's send, attach or close after its earlier ones. */
    #enqueue(id: string, run: () => Promise<void>): Promise<void> {
        // send after the socket's earlier sends and closes
        const previous = this.#pending.get(id) ?? Promise.resolve();
        const next = previous.then(run);

        // store it as the socket's last, capturing its failure
        const settled = next.catch((error: unknown) =>
            this.#instruments.captureException(error, { isEscaped: true }),
        );
        this.#pending.set(id, settled);

        // forget a socket's queue once its last send or close settled
        settled
            .then(() => {
                if (this.#pending.get(id) === settled) {
                    this.#pending.delete(id);
                }
            })
            .catch(reportError);

        return settled;
    }

    /** The headers proving the instance to its host, none for a host in this process. */
    #headers(): Record<string, string> {
        return "secret" in this.#proof ? { authorization: `Bearer ${this.#proof.secret}` } : {};
    }
}

/** What a host keeps beside a socket: the instance that accepted it and its acceptance. */
export const HostSocketAttachment = schema.object({
    /** The instance. */
    instance: schema.string().min(1),
    /** Its acceptance. */
    acceptance: SocketAcceptance,
    /** Whether the host vouches for each of its calls, which a host restart cannot resume. */
    isVouched: schema.boolean(),
});
/** What a host keeps beside a socket. */
export type HostSocketAttachment = schema.Infer<typeof HostSocketAttachment>;

/** A socket the host keeps for an instance, with the acceptance the instance answered. */
export type HostSocket = ServerSocket<HostSocketAttachment>;

/** What a listener keeping a host's sockets serves: its requests and its sockets' events. */
export interface HostListening {
    /** Answer a request, accepting an upgrade its answer accepts and stating a refusal. */
    readonly fetch: (
        request: Request,
    ) => Promise<Response | ServerUpgrade<HostSocketAttachment | SocketRefusal>>;
    /** Take the kept sockets' events, and state a refused socket's refusal. */
    readonly websocket: ServerSocketHandler<HostSocketAttachment | SocketRefusal>;
}

/** An upgrade's refusal, stated on its socket as one frame and a policy close. */
export class SocketRefusal {
    /** The failure the upgrade's answer states. */
    readonly failure: Failure;
    /** The headers of the refused socket's upgrade, with the refusal subprotocol if offered. */
    readonly headers: Readonly<Record<string, string>>;

    /** Take the failure a refused upgrade states, and its upgrade's headers. */
    private constructor(failure: Failure, headers: Readonly<Record<string, string>>) {
        this.failure = failure;
        this.headers = headers;
    }

    /** Read an answer's refusal of an upgrade, absent for one that switches or accepts a socket. */
    static async of(
        upgrade: WebSocketUpgrade | undefined,
        answer: Response,
    ): Promise<SocketRefusal | undefined> {
        // refuse an upgrade the response neither switches nor accepts
        if (
            upgrade === undefined ||
            answer.status === SWITCHING_STATUS ||
            answer.headers.has(SOCKET_HEADER)
        ) {
            return undefined;
        }

        // select the refusal subprotocol a client offered, as servers otherwise select the first offered
        const headers = upgrade.protocols.includes(REFUSAL_PROTOCOL)
            ? { "sec-websocket-protocol": REFUSAL_PROTOCOL }
            : {};

        // read the answer's failure, else state that a plain answer has no socket
        const failure = Failure.isFailed(answer)
            ? await Failure.read(answer)
            : Failure.of(
                  ObjectError.of(
                      "SOCKET_HANDLER_NOT_FOUND",
                      `socket handler not found: the upgrade's answer has status ${answer.status}`,
                  ),
              );

        return new SocketRefusal(failure, headers);
    }

    /** State the refusal on a socket as it opens: its failure, then a close naming its reason. */
    async send(socket: Pick<ServerSocket<unknown>, "send" | "close">): Promise<void> {
        // send the failure as a call error's body, with its wait, then close
        const error = present(
            CallError.of(Failure.error(this.failure)),
            "the refusal's call error",
        );
        await socket.send(JSON.stringify(error));
        socket.close(WebSocketClosure.policy, `upgrade refused: ${this.failure.reason}`);
    }
}

/** How a host vouches for an accepted socket's calls: the socket's URL and the caller's voucher. */
interface Vouching {
    /** The URL each call is read below. */
    readonly url: string;
    /** The voucher of each call's caller. */
    readonly voucher: Voucher;
}

/** Hand an instance a request its host makes at a path below its origin. */
export type SocketDelivery = (
    instanceId: string,
    path: string,
    request: RequestInit & { readonly headers: Record<string, string> },
) => Promise<Response>;

/** The host's side of sockets: the WebSockets it keeps for its instances. */
export class SocketHost {
    /** The open sockets, by instance and identifier. */
    readonly #held = new Map<string, Map<string, HostSocket>>();
    /** Instances whose sockets stay open at the host while the instance sleeps. */
    readonly #parked = new Set<string>();
    /** The last delivered event of each socket, which the next one follows in order. */
    readonly #delivering = new Map<HostSocket, Promise<void>>();
    /** Hand an instance its host sockets' events, over HTTP or directly in this process. */
    readonly #deliver: SocketDelivery | SocketHandler;
    /** The in-process instances' sides, cached by instance identifier. */
    readonly #instances = new Map<string, Sockets>();
    /** The instruments capturing the closes instances refuse. */
    readonly #instruments: TelemetryScope;
    /** The telemetry the in-process instances' sides capture on. */
    readonly #telemetry: Environment["telemetry"];
    /** The vouchers of answers the host has yet to accept, by instance and socket identifier. */
    readonly #vouching = new Map<string, Vouching>();
    /** The vouchers of accepted sockets, by the attachment each socket keeps until it closes. */
    readonly #vouchers = new WeakMap<HostSocketAttachment, Vouching>();
    /** The stop of waiting for the revocation of each vouched socket's caller, by attachment. */
    readonly #waits = new WeakMap<HostSocketAttachment, AbortController>();

    /** Keep sockets, delivering their events to their instances, captures on a telemetry. */
    constructor(deliver: SocketDelivery | SocketHandler, telemetry: Environment["telemetry"]) {
        this.#deliver = deliver;
        this.#telemetry = telemetry;
        this.#instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** The side of an instance in this process, sending through the host directly. */
    instance(id: string): Sockets {
        // reuse the instance's cached handle, else open one directly on this host
        const known = this.#instances.get(id);
        if (known !== undefined) {
            return known;
        }
        const created = new Sockets(this.#direct(id), { instance: id }, this.#telemetry);
        this.#instances.set(id, created);

        return created;
    }

    /** Build the direct in-process host handle for an instance. */
    #direct(instanceId: string): DirectSocketHost {
        return {
            list: () =>
                [...this.#sockets(instanceId).values()].map((socket) =>
                    SocketHost.#describe(socket.attachment.acceptance),
                ),
            send: async (id, message) => {
                const socket = this.#sockets(instanceId).get(id);
                if (socket !== undefined) {
                    await socket.send(message);
                }
            },
            close: (id, code, reason) => {
                // skip closes for parked instances
                if (this.#parked.has(instanceId)) {
                    return;
                }
                this.#sockets(instanceId).get(id)?.close(code, reason);
            },
            attach: (id, attachment) => {
                const socket = this.#sockets(instanceId).get(id);
                if (socket !== undefined) {
                    socket.attachment.acceptance = { ...socket.attachment.acceptance, attachment };
                }
            },
        };
    }

    /** The handler a listener serving host sockets takes. */
    get websocket(): ServerSocketHandler<HostSocket["attachment"]> {
        return {
            maxPayloadLength: MESSAGE_BYTES,
            open: (socket) => {
                // keep the socket, then tell its instance before any of its messages
                const { instance, acceptance } = socket.attachment;
                this.#upsertSockets(instance).set(acceptance.id, socket);
                this.#enqueue(socket, () => this.#open(socket));
            },
            message: (socket, message) => {
                // answer the declared text ahead of the queue, which waits for the instance
                const { instance, acceptance } = socket.attachment;
                const { respond } = acceptance;
                if (respond !== undefined && message === respond.request && this.#isKept(socket)) {
                    socket.send(respond.response).catch((error: unknown) => {
                        this.#instruments.captureException(error, { isEscaped: true });
                    });
                }
                // release parked sockets on a real frame
                else if (this.#parked.has(instance)) {
                    this.release(instance, SLEEP_RESTART_REASON);
                }
                // hand over any other message after the earlier ones
                else {
                    this.#enqueue(socket, () => this.#message(socket, message));
                }
            },
            close: (socket, code, reason) => {
                // record the close the runtime saw, such as a drop for a message over the limit
                const { instance, acceptance } = socket.attachment;
                this.#instruments.log.info("destack.socket.closed", {
                    "destack.socket.instance": instance,
                    "destack.websocket.close.code": code,
                    "destack.websocket.close.reason": reason,
                });

                // drop a parked socket from the host map
                if (this.#parked.has(instance)) {
                    const sockets = this.#held.get(instance);
                    sockets?.delete(acceptance.id);
                    if (sockets !== undefined && sockets.size === 0) {
                        this.#held.delete(instance);
                        this.#parked.delete(instance);
                    }
                    this.#waits.get(socket.attachment)?.abort();
                    this.#waits.delete(socket.attachment);

                    return;
                }
                this.#enqueue(socket, () => this.#close(socket, code, reason));
            },
        };
    }

    /** Answer a listener's requests through a fetch, keeping the sockets its answers accept. */
    listen(fetch: (request: Request) => Promise<Response>): HostListening {
        const kept = this.websocket;

        return {
            fetch: async (request) => {
                // answer the request, a thrown failure as its failed answer
                const answer = await fetch(request).catch((error: unknown) =>
                    CallError.response(error, this.#telemetry),
                );
                const upgrade = WebSocketUpgrade.of(request);
                const refusal = await SocketRefusal.of(upgrade, answer);
                // open a refused upgrade's socket to state its refusal
                if (refusal !== undefined) {
                    return { attachment: refusal, headers: refusal.headers };
                }
                // keep the socket of an upgrade, passing an acceptance a plain call answers on to its caller
                else if (upgrade !== undefined && answer.headers.has(SOCKET_HEADER)) {
                    return this.accept(answer);
                }

                return answer;
            },
            websocket: {
                maxPayloadLength: MESSAGE_BYTES,
                open: (socket) => {
                    // keep an accepted socket
                    if (SocketHost.#isAccepted(socket)) {
                        kept.open?.(socket);
                    }
                    // state a refused one's refusal
                    else if (socket.attachment instanceof SocketRefusal) {
                        void socket.attachment.send(socket).catch((error: unknown) => {
                            this.#instruments.captureException(error, { isEscaped: true });
                        });
                    }
                },
                message: (socket, message) => {
                    // deliver an accepted socket's message, dropping a refused one's
                    if (SocketHost.#isAccepted(socket)) {
                        kept.message(socket, message);
                    }
                },
                close: (socket, code, reason) => {
                    // deliver an accepted socket's close, dropping a refused one's
                    if (SocketHost.#isAccepted(socket)) {
                        kept.close?.(socket, code, reason);
                    }
                },
            },
        };
    }

    /** Report whether a listener's socket is one an instance accepted. */
    static #isAccepted(
        socket: ServerSocket<HostSocketAttachment | SocketRefusal>,
    ): socket is HostSocket {
        return !(socket.attachment instanceof SocketRefusal);
    }

    /** Vouch for each call of the socket an upgrade's answer accepts, through a voucher. */
    vouch(answer: Response, url: string, voucher: Voucher): void {
        const { instance, acceptance } = SocketHost.#accepted(answer);
        this.#vouching.set(`${instance} ${acceptance.id}`, { url, voucher });
    }

    /** Accept the WebSocket an instance accepted in its answer, keeping it by its instance. */
    accept(answer: Response): ServerUpgrade<HostSocket["attachment"]> {
        // attach the instance, its acceptance and whether the host vouches for its calls
        const { instance, acceptance } = SocketHost.#accepted(answer);
        const key = `${instance} ${acceptance.id}`;
        const vouching = this.#vouching.get(key);
        this.#vouching.delete(key);
        const attachment = { instance, acceptance, isVouched: vouching !== undefined };

        // keep the voucher with the attachment, which lives as long as its socket
        if (vouching !== undefined) {
            this.#vouchers.set(attachment, vouching);
        }

        return {
            attachment,
            ...(acceptance.protocol === undefined
                ? {}
                : { headers: { "sec-websocket-protocol": acceptance.protocol } }),
        };
    }

    /** Read the instance and its acceptance an upgrade's answer names. */
    static #accepted(answer: Response): {
        readonly instance: string;
        readonly acceptance: SocketAcceptance;
    } {
        // require the acceptance and the instance beside it
        const accepted = answer.headers.get(SOCKET_HEADER);
        const instance = answer.headers.get(SOCKET_INSTANCE_HEADER);
        if (accepted === null || instance === null) {
            throw ObjectError.of(
                "INSTANCE_UNREACHABLE",
                `could not read a socket acceptance for a named instance in the response of status '${String(answer.status)}'`,
            );
        }

        return { instance, acceptance: SocketAcceptance.parse(JSON.parse(accepted)) };
    }

    /** Reach a server in this process through a fetch, for its requests and its WebSockets. */
    network(fetch: (request: Request) => Promise<Response>): Pick<Network, "fetch"> & {
        /** Open a WebSocket to the server. */
        readonly websocket: (
            url: string,
            protocols?: string | readonly string[],
        ) => MemoryWebSocket;
    } {
        return {
            fetch,
            websocket: (url, protocols = []) =>
                this.open(fetch, WebSocketUpgrade.to(url, [protocols].flat())),
        };
    }

    /** Open a WebSocket in this process: its upgrade through a fetch, its server end kept here. */
    open(
        fetch: (request: Request) => Promise<Response>,
        upgrade: WebSocketUpgrade,
    ): MemoryWebSocket {
        // connect the client's end to the server's end the host keeps
        let server: HostSocket | undefined;
        const client: MemoryWebSocket = new MemoryWebSocket(
            upgrade.request.url.replace(/^http/u, "ws"),
            (message) => {
                if (server !== undefined) {
                    this.websocket.message(server, message);
                }
            },
            (code, reason) => {
                if (server !== undefined) {
                    this.websocket.close?.(server, code, reason);
                }
                client.closed(code, reason);
            },
        );

        // send the upgrade, reading a thrown failure as its failed answer
        void fetch(upgrade.request)
            .catch((error: unknown) => CallError.response(error, this.#telemetry))
            .then(async (answer) => {
                // open a socket the instance refused to state its refusal
                const refusal = await SocketRefusal.of(upgrade, answer);
                if (refusal !== undefined) {
                    client.opened(refusal.headers["sec-websocket-protocol"] ?? "");
                    await refusal.send({
                        send: async (message) => client.received(message),
                        close: (code, reason) =>
                            client.closed(code ?? WebSocketClosure.normal, reason ?? ""),
                    });

                    return;
                }

                // keep the accepted socket's server end under its instance, its sends arriving at the client
                const { attachment } = this.accept(answer);
                const { acceptance } = attachment;
                server = {
                    attachment,
                    send: async (message) => client.received(message),
                    close: (code, reason) =>
                        client.closed(code ?? WebSocketClosure.normal, reason ?? ""),
                };
                this.websocket.open?.(server);
                client.opened(acceptance.protocol ?? "");
            })
            .catch((error: unknown) => {
                // close a socket whose accepting or refusing failed
                this.#instruments.captureException(error, { isEscaped: true });
                client.closed(WebSocketClosure.policy, "upgrade failed");
            });

        return client;
    }

    /** Answer an instance's listing of its sockets, or its send, attach or close of one. */
    async answer(instanceId: string, request: Request): Promise<Response> {
        // list every host socket of the instance
        const sockets = this.#sockets(instanceId);
        const { pathname } = new URL(request.url);
        if (pathname === WorkloadPath.socket) {
            return Response.json(
                [...sockets.values()].map((socket) =>
                    SocketHost.#describe(socket.attachment.acceptance),
                ),
            );
        }

        // drop a call to a closed socket, as a WebSocket discards sends once closed
        const id = decodeURIComponent(pathname.slice(WorkloadPath.socket.length + 1));
        const socket = sockets.get(id);
        if (socket === undefined) {
            await request.body?.cancel();
        }
        // close the socket with the request's code and reason
        else if (request.method === "DELETE") {
            const closed = await SocketMessage.closed(request);
            socket.close(closed?.code, closed?.reason);
        }
        // replace its stored value
        else if (request.method === "PUT") {
            const attachment = schema.json().parse(await request.json());
            socket.attachment.acceptance = { ...socket.attachment.acceptance, attachment };
        }
        // send to it otherwise, answering once its buffer took the message
        else {
            await socket.send(await SocketMessage.read(request));
        }

        return new Response(null, { status: 204 });
    }

    /** Park an idle instance's open sockets at the host. */
    park(instanceId: string): boolean {
        if (this.#sockets(instanceId).size === 0) {
            return false;
        }
        this.#parked.add(instanceId);

        return true;
    }

    /** Close every socket of a stopping or waking instance as a restart. */
    release(instanceId: string, reason = "the instance stopped: open anew"): void {
        this.#parked.delete(instanceId);
        for (const socket of this.#sockets(instanceId).values()) {
            socket.close(WebSocketClosure.restart, reason);
        }
        this.#held.delete(instanceId);
    }

    /** Close sockets only when the instance is still parked. */
    releaseParked(instanceId: string, isWake = false): void {
        if (!this.#parked.has(instanceId)) {
            return;
        }
        this.release(instanceId, isWake ? SLEEP_RESTART_REASON : undefined);
    }

    /** Deliver a socket's event after its earlier ones, capturing a failed delivery. */
    #enqueue(socket: HostSocket, deliver: () => Promise<void>): void {
        // deliver after the socket's earlier events
        const previous = this.#delivering.get(socket) ?? Promise.resolve();
        const delivered = previous
            .then(deliver)
            .catch((error: unknown) =>
                this.#instruments.captureException(error, { isEscaped: true }),
            );
        this.#delivering.set(socket, delivered);

        // forget a socket's queue once its last event arrived
        delivered
            .then(() => {
                if (this.#delivering.get(socket) === delivered) {
                    this.#delivering.delete(socket);
                }
            })
            .catch(reportError);
    }

    /** Hand a host socket's opening to its instance. */
    async #open(socket: HostSocket): Promise<void> {
        // deliver directly to an in-process handler
        if (typeof this.#deliver !== "function") {
            const { instance, acceptance } = socket.attachment;
            const sockets = this.instance(instance);
            const target = sockets.socket(SocketHost.#describe(acceptance));
            await this.#deliver.open?.(target);
            await sockets.settled(acceptance.id);

            return;
        }

        // deliver over HTTP otherwise
        await this.#event(socket, { method: "PUT" });
    }

    /** Hand a host socket's message to its instance. */
    async #message(socket: HostSocket, message: string | Uint8Array): Promise<void> {
        // drop a message of a socket its instance released
        if (!this.#isKept(socket)) {
            return;
        }

        // hand the message over as it arrived, a call vouched for by the host
        const bytes = typeof message === "string" ? message : new Uint8Array(message);
        const vouched = await this.#vouched(socket, bytes);
        if (vouched === undefined) {
            return;
        }

        // deliver directly to an in-process handler, closing the socket if it refuses the message
        if (typeof this.#deliver !== "function") {
            const { instance, acceptance } = socket.attachment;
            const sockets = this.instance(instance);
            const target = sockets.socket(SocketHost.#describe(acceptance));
            try {
                await this.#deliver.message(target, vouched);
                await sockets.settled(acceptance.id);
            } catch (error) {
                socket.close(
                    WebSocketClosure.internalError,
                    `event refused: ${Failure.of(error).reason}`,
                );
                throw error;
            }

            return;
        }

        // deliver over HTTP otherwise
        await this.#event(socket, SocketMessage.request(vouched));
    }

    /** Vouch for a message's call through its socket's voucher, absent once it closes. */
    async #vouched(
        socket: HostSocket,
        message: string | Uint8Array<ArrayBuffer>,
    ): Promise<string | Uint8Array<ArrayBuffer> | undefined> {
        // pass messages of a socket the host does not vouch for
        const { isVouched } = socket.attachment;
        if (!isVouched) {
            return message;
        }

        // refuse binary frames on a vouched socket, which cannot be parsed or header-stripped
        if (typeof message !== "string") {
            socket.close(WebSocketClosure.policy, "binary frames are forbidden on vouched sockets");

            return undefined;
        }

        // close a socket whose voucher a restart lost, which its client opens again
        const vouching = this.#vouchers.get(socket.attachment);
        if (vouching === undefined) {
            socket.close(WebSocketClosure.restart, "the host restarted: vouch for the calls anew");

            return undefined;
        }

        // set the call's caller as the voucher answers
        const call = CallFrame.request(message, vouching.url);
        if (call === undefined) {
            return message;
        }
        try {
            const authentication = await vouching.voucher(call);
            this.#closeAt(socket, authentication?.revocation);

            return CallFrame.forward(message, authentication);
        } catch (error) {
            // answer a call with a credential of its own, leaving the socket to the others
            const refused = CallError.report(error, this.#telemetry);
            if (call.headers.has("authorization")) {
                await socket.send(await CallFrame.refuse(message, refused));

                return undefined;
            }

            // close a socket whose session no longer vouches, which its client opens again as it is now
            socket.close(WebSocketClosure.policy, SESSION_ENDED);

            return undefined;
        }
    }

    /** Close a socket once its latest caller's credential is revoked. */
    #closeAt(socket: HostSocket, revocation: AbortSignal | undefined): void {
        // stop waiting for the caller of an earlier call
        this.#waits.get(socket.attachment)?.abort();
        if (revocation === undefined) {
            return;
        }

        // close the socket at the revocation, unless it closes before
        const waiting = new AbortController();
        this.#waits.set(socket.attachment, waiting);
        const close = () => socket.close(WebSocketClosure.policy, SESSION_ENDED);
        revocation.addEventListener("abort", close, { once: true, signal: waiting.signal });
        if (revocation.aborted) {
            close();
        }
    }

    /** Hand a host socket's close to its instance and forget the socket. */
    async #close(socket: HostSocket, code: number, reason: string): Promise<void> {
        // forget the socket, delivering its close to an instance that still keeps it, a released one needing none
        const isKept = this.#isKept(socket);
        const { instance, acceptance } = socket.attachment;
        this.#held.get(instance)?.delete(acceptance.id);
        this.#waits.get(socket.attachment)?.abort();
        if (!isKept) {
            return;
        }

        // deliver directly to an in-process handler
        if (typeof this.#deliver !== "function") {
            const sockets = this.instance(instance);
            const target = sockets.socket(SocketHost.#describe(acceptance));
            await this.#deliver.close(target, code);
            await sockets.settled(acceptance.id);

            return;
        }

        // deliver over HTTP otherwise
        await this.#event(socket, SocketMessage.close(code, reason));
    }

    /** Report whether the host still keeps a socket for its instance, which a release ends. */
    #isKept(socket: HostSocket): boolean {
        const { instance, acceptance } = socket.attachment;

        return this.#held.get(instance)?.get(acceptance.id) === socket;
    }

    /** Deliver a host socket's event to its instance below the socket's path. */
    async #event(
        socket: HostSocket,
        request: RequestInit & { readonly method: string },
    ): Promise<void> {
        if (typeof this.#deliver !== "function") {
            return;
        }

        // deliver the event below the socket's path, describing the socket
        const { instance, acceptance } = socket.attachment;
        const description = SocketHost.#describe(acceptance);
        const headers = new Headers(request.headers);
        headers.set(SOCKET_HEADER, JSON.stringify(description));
        const response = await this.#deliver(
            instance,
            `${WorkloadPath.socket}/${encodeURIComponent(acceptance.id)}`,
            { ...request, headers: Object.fromEntries(headers) },
        );
        const isJson =
            response.headers.get("content-type")?.startsWith("application/json") === true;
        const answered: unknown = isJson ? await response.json() : await response.arrayBuffer();

        // pass an accepted event
        if (response.ok) {
            return;
        }

        // log a refused event
        const { data } = RefusalBody.safeParse(answered);
        this.#instruments.log.warn("destack.socket.refused", {
            "destack.socket.instance": instance,
            "destack.socket.id": acceptance.id,
            "http.request.method": request.method,
            "http.response.status_code": response.status,
            "error.type": data?.reason ?? String(response.status),
            ...(data === undefined ? {} : { "error.message": data.message }),
        });

        // close its socket, unless the event was its close
        if (request.method !== "DELETE") {
            socket.close(
                WebSocketClosure.internalError,
                `event refused: ${data?.reason ?? response.status}`,
            );
        }
    }

    /** Describe an accepted socket as its instance reads it. */
    static #describe(acceptance: SocketAcceptance): SocketDescription {
        return { id: acceptance.id, attachment: acceptance.attachment };
    }

    /** Read the open sockets of an instance, none for an instance without any. */
    #sockets(instanceId: string): ReadonlyMap<string, HostSocket> {
        return this.#held.get(instanceId) ?? new Map();
    }

    /** Read the open sockets of an instance, adding an empty set for its first. */
    #upsertSockets(instanceId: string): Map<string, HostSocket> {
        let sockets = this.#held.get(instanceId);
        if (sockets === undefined) {
            sockets = new Map();
            this.#held.set(instanceId, sockets);
        }

        return sockets;
    }
}

/** A socket message as a request between a host and an instance: text by its content type. */
export const SocketMessage = {
    /** Send a text or binary message as a request's body. */
    request(message: string | Uint8Array<ArrayBuffer>): RequestInit & { readonly method: string } {
        return typeof message === "string"
            ? {
                  method: "POST",
                  body: message,
                  headers: { "content-type": TEXT_TYPE },
              }
            : { method: "POST", body: message };
    },

    /** Read the text or binary message a request carries. */
    async read(request: Request): Promise<string | Uint8Array<ArrayBuffer>> {
        return request.headers.get("content-type") === TEXT_TYPE
            ? await request.text()
            : new Uint8Array(await request.arrayBuffer());
    },

    /** Close a socket as a request with a sendable code and reason, none for no status. */
    close(code: number, reason: string): RequestInit & { readonly method: string } {
        return code === WebSocketClosure.noStatus
            ? { method: "DELETE" }
            : {
                  method: "DELETE",
                  body: JSON.stringify({ code: WebSocketClosure.sendable(code), reason }),
              };
    },

    /** Read a close request's code and reason, absent for a close without them. */
    async closed(request: Request): Promise<SocketClose | undefined> {
        const text = await request.text();

        return text === "" ? undefined : SocketClose.parse(JSON.parse(text));
    },
};

/** The code and reason a socket closes with (RFC 6455 7.4). */
const SocketClose = schema.object({
    /** The close code. */
    code: schema.number().int(),
    /** Why it closed. */
    reason: schema.string(),
});
/** The code and reason a socket closes with. */
type SocketClose = schema.Infer<typeof SocketClose>;
