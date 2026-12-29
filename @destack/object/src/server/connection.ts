import { CALLER_HEADER } from "@destack/access";
import { ServerPeer } from "@orpc/standard-server-peer";
import type { StandardRequest, StandardResponse } from "@orpc/standard-server";
import { CallError } from "../error/index.ts";
import { BOOKMARK_HEADER } from "../procedure/bookmark.ts";
import { present, schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import {
    type Environment,
    type MemoryWebSocket,
    Telemetry,
    WebSocketClosure,
    type WebSocketUpgrade,
} from "@destack/environment";
import {
    type Sockets,
    SocketHost,
    type HostListening,
    type HostSocketAttachment,
    type Socket,
} from "../workload/socket.ts";
import type { Server } from "./http.ts";
import { ACCESS_HEADER, RequestContext, type RequestContextOptions } from "./context.ts";
import type { StandardRPCHandler } from "@orpc/server/standard";

/** The value a host keeps beside a connection's socket: the package whose server accepted it. */
export const ObjectConnectionAttachment = schema.object({
    /** The package. */
    connection: PackageId,
});
/** The value a host keeps beside a connection's socket. */
export type ObjectConnectionAttachment = schema.Infer<typeof ObjectConnectionAttachment>;

/** The upgrade's credentials and trace, which no call takes over: each call sends its own. */
const UPGRADE_HEADERS = [
    "authorization",
    "sec-websocket-protocol",
    CALLER_HEADER,
    "traceparent",
    "tracestate",
] as const;

/** The answer to a call frame no procedure matches. */
const NOT_FOUND: StandardResponse = {
    status: 404,
    headers: {},
    body: "procedure not found",
};

/** The instance a process's connection host keeps every socket under. */
const CONNECTIONS_INSTANCE = "connections";

/** The reason a closed connection ends its calls with. */
export class ConnectionClosure extends DOMException {
    /** Whether the client left, such as a page that closes or reloads. */
    readonly isGone: boolean;

    /** Read a socket's close code. */
    constructor(code: number) {
        super("the connection closed", "AbortError");
        this.isGone = code === WebSocketClosure.goingAway;
    }
}

/** One client's socket at a server: its calls and follows, as the upgrade's caller. */
export class ObjectConnectionServer {
    /** The socket the host keeps for the server. */
    readonly socket: Socket;
    /** The upgrade URL each call is read below. */
    readonly #url: string;
    /** The upgrade headers without credentials and trace, copied onto each call. */
    readonly #baseHeaders: Headers;
    /** Verify a call's caller as the server verifies a request's. */
    readonly #authenticate: (request: Request) => Promise<RequestContextOptions>;
    /** Read the procedures the calls run, the server's current ones. */
    readonly #procedures: () => StandardRPCHandler<RequestContext>;
    /** The peer decoding the calls and encoding their answers and pages. */
    readonly #peer: ServerPeer;
    /** The telemetry a failed call no one awaits reports to. */
    readonly #telemetry: Environment["telemetry"];
    /** The calls running now, each settling once its answer or its follow's last page went out. */
    readonly #running = new Set<Promise<void>>();
    /** The abort of every call as the socket closes, a call decoded after the close included. */
    readonly #closed = new AbortController();

    /** Serve a socket's calls as the caller an upgrade verified. */
    constructor(
        socket: Socket,
        upgrade: Request,
        procedures: () => StandardRPCHandler<RequestContext>,
        telemetry: Environment["telemetry"],
        authenticate: (request: Request) => Promise<RequestContextOptions>,
    ) {
        // strip the upgrade's credentials and trace once for every call on this connection
        const baseHeaders = new Headers(upgrade.headers);
        for (const name of UPGRADE_HEADERS) {
            baseHeaders.delete(name);
        }

        // take the socket, the upgrade's verified caller and the procedures, decoding calls as a peer
        this.socket = socket;
        this.#url = upgrade.url;
        this.#baseHeaders = baseHeaders;
        this.#procedures = procedures;
        this.#telemetry = telemetry;
        this.#authenticate = authenticate;
        this.#peer = new ServerPeer((message) =>
            socket.send(typeof message === "string" ? message : new TextDecoder().decode(message)),
        );
    }

    /** Take one text frame, starting its call without waiting for the answer it sends later. */
    message(frame: string): void {
        const handled = this.#peer
            .message(frame, (request) => this.#answer(request))
            .then(() => undefined)
            .catch((error: unknown) => {
                // report a failed call, but not one still running as the socket closed, which its closing peer rejects
                if (!this.#closed.signal.aborted) {
                    CallError.report(error, this.#telemetry);
                }
            });
        this.#track(handled);
    }

    /** End every call and follow of a closed socket, settling once each one finished. */
    async close(code: number): Promise<void> {
        this.#closed.abort(new ConnectionClosure(code));
        this.#peer.close();
        while (this.#running.size > 0) {
            await Promise.allSettled(this.#running);
        }
    }

    /** Count a call as running until it settles. */
    #track(running: Promise<void>): void {
        this.#running.add(running);
        running.finally(() => this.#running.delete(running)).catch(reportError);
    }

    /** Answer one call in its own context: the upgrade's caller, the call's headers and abort. */
    async #answer(request: StandardRequest): Promise<StandardResponse> {
        // read the call as a request beside the upgrade, aborted as its client stops it or the socket closes
        const headers = new Headers(this.#baseHeaders);
        for (const [name, value] of Object.entries(request.headers)) {
            // join a repeated header, leaving out an absent one
            if (Array.isArray(value)) {
                headers.set(name, value.join(", "));
            } else if (value !== undefined) {
                headers.set(name, value);
            }
        }
        // preserve upgrade-level read confinement across call frames
        if (this.#baseHeaders.get(ACCESS_HEADER) === "read") {
            headers.set(ACCESS_HEADER, "read");
        }
        const closed = this.#closed.signal;
        const signal =
            request.signal === undefined ? closed : AbortSignal.any([request.signal, closed]);
        const called = new Request(this.#url, { headers, signal });

        // run the procedure below the call's trace, its caller verified for this call
        const context = new RequestContext(called, await this.#authenticate(called));
        const parent = Telemetry.extract(headers, this.#telemetry);
        const { response } = await this.#telemetry.context.with(parent, () =>
            this.#procedures().handle(
                { ...request, signal, body: () => Promise.resolve(request.body) },
                { context },
            ),
        );
        if (response === undefined) {
            return NOT_FOUND;
        }

        // answer the watermarks the call observed, for the client's later calls to wait for
        const { observed } = context;
        const answered =
            observed.watermarks.length === 0
                ? response.headers
                : { ...response.headers, [BOOKMARK_HEADER]: observed.format() };

        return { ...response, headers: answered };
    }
}

/** The connections of a process's servers, their sockets kept in the process. */
export class ObjectConnectionHost {
    /** The servers' side of the kept sockets, which each served server takes. */
    readonly sockets: Sockets;
    /** The host keeping the sockets. */
    readonly #host: SocketHost;
    /** The servers taking the connections' frames, by package. */
    readonly #servers = new Map<string, Pick<Server, "sockets">>();

    /** Keep sockets in this process, capturing failed deliveries on a telemetry. */
    constructor(telemetry: Environment["telemetry"]) {
        // deliver each connection's events directly to the server of its package
        this.#host = new SocketHost(
            {
                message: (socket, message) =>
                    this.#server(socket.attachment).message(socket, message),
                close: (socket, code) => this.#server(socket.attachment).close(socket, code),
            },
            telemetry,
        );

        // send through the host directly as its one instance in this process
        this.sockets = this.#host.instance(CONNECTIONS_INSTANCE);
    }

    /** Report whether a kept socket is a connection host's, by the instance that accepted it. */
    static isKept(attachment: HostSocketAttachment): boolean {
        return attachment.instance === CONNECTIONS_INSTANCE;
    }

    /** The host keeping the sockets, which a listener hands their events. */
    get host(): SocketHost {
        return this.#host;
    }

    /** Answer a listener's requests through a fetch, keeping the sockets its answers accept. */
    listen(fetch: (request: Request) => Promise<Response>): HostListening {
        return this.#host.listen(fetch);
    }

    /** Take a package's connections at a server, replacing its earlier one. */
    serve(packageId: PackageId, server: Pick<Server, "sockets">): void {
        this.#servers.set(packageId, server);
    }

    /** Open a socket through a fetch answering its upgrade, keeping the accepted socket here. */
    open(
        fetch: (upgrade: Request) => Promise<Response>,
        upgrade: WebSocketUpgrade,
    ): MemoryWebSocket {
        return this.#host.open(fetch, upgrade);
    }

    /** Reach a server in this process, keeping the sockets it accepts here. */
    network(fetch: (request: Request) => Promise<Response>): ReturnType<SocketHost["network"]> {
        return this.#host.network(fetch);
    }

    /** Read the server taking a connection's frames by the package it names. */
    #server(attachment: unknown): Pick<Server, "sockets">["sockets"] {
        // look up the registered package directly when the attachment already carries its identifier
        if (
            typeof attachment === "object" &&
            attachment !== null &&
            "connection" in attachment &&
            typeof attachment.connection === "string"
        ) {
            const served = this.#servers.get(attachment.connection);
            if (served !== undefined) {
                return served.sockets;
            }
        }

        // validate the attachment and report the missing package otherwise
        const { connection } = ObjectConnectionAttachment.parse(attachment);
        const served = this.#servers.get(connection);

        return present(served, `the server of package '${connection}'`).sockets;
    }
}
