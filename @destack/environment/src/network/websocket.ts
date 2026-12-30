import type { ClientSocket, RelaySocket } from "./network.ts";

/** The prefix of the subprotocol with a bearer token, written as it is. */
const BEARER_PROTOCOL_PREFIX = "destack.bearer.";

/** The subprotocol a client offers to read why a server refused its upgrade. */
export const REFUSAL_PROTOCOL = "destack.refusal";

/** The characters of a subprotocol: an HTTP token (RFC 6455 4.1, RFC 9110 5.6.2). */
const TOKEN_CHARACTERS = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

/** The close codes a peer reports but never sends (RFC 6455 7.4.1). */
const UNSENT_CODES: ReadonlySet<number> = new Set([1005, 1006, 1015]);

/** The close codes an end sends on purpose: normal, going away and restart (RFC 6455 7.4.1). */
const PLANNED_CODES: ReadonlySet<number> = new Set([1000, 1001, 1012]);

/** The headers a WebSocket client writes itself for each upgrade (RFC 6455 4.1). */
const CLIENT_HEADERS = [
    "upgrade",
    "connection",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-protocol",
];

/** The close codes of a WebSocket (RFC 6455 7.4.1). */
export const WebSocketClosure = {
    /** A normal close. */
    normal: 1000,
    /** An end that goes away, such as a server stopping or a page leaving. */
    goingAway: 1001,
    /** A close frame without a status code, which a peer reports but never sends. */
    noStatus: 1005,
    /** A connection lost without a close frame, which a peer reports but never sends. */
    abnormal: 1006,
    /** A message or opening that breaks the endpoint's policy, such as a refused upgrade. */
    policy: 1008,
    /** A message longer than an end takes. */
    messageTooBig: 1009,
    /** An end on an unexpected condition, such as a lost upstream. */
    internalError: 1011,
    /** A server restarting, which its client reconnects after. */
    restart: 1012,

    /** Read a close code a peer may send in place of a reported one. */
    sendable(code: number): number {
        // close without a status as a normal close
        if (code === WebSocketClosure.noStatus) {
            return WebSocketClosure.normal;
        }
        // close a lost connection as an unexpected condition
        else if (UNSENT_CODES.has(code)) {
            return WebSocketClosure.internalError;
        }

        return code;
    },

    /** Report whether an end sends a close code on purpose. */
    isPlanned(code: number): boolean {
        return PLANNED_CODES.has(code);
    },
};

/** A received WebSocket message as text, or as the bytes of its ArrayBuffer. */
export const WebSocketMessage = {
    /** Read a message event's data, which a client socket receives as text or an ArrayBuffer. */
    of(data: unknown): string | Uint8Array<ArrayBuffer> {
        // take text as it is
        if (typeof data === "string") {
            return data;
        }
        // take the bytes of a binary message
        else if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }

        throw new TypeError("a client socket receives text or ArrayBuffers");
    },
};

/** How a subprotocol writes its header value: base64url, or as it is for a token. */
export type HeaderEncoding = "base64url" | "token";

/** A header a socket opening carries as a subprotocol, as browsers send none. */
export class HeaderProtocol {
    /** The prefix the subprotocol starts with. */
    readonly prefix: string;
    /** How the value reads after the prefix. */
    readonly encoding: HeaderEncoding;

    /** Encode values under a prefix. */
    constructor(prefix: string, encoding: HeaderEncoding) {
        this.prefix = prefix;
        this.encoding = encoding;
    }

    /** Write a value as the subprotocol a client offers in place of its header. */
    write(value: string): string {
        // encode any value as base64url
        if (this.encoding === "base64url") {
            const encoded = new TextEncoder()
                .encode(value)
                .toBase64({ alphabet: "base64url", omitPadding: true });

            return `${this.prefix}${encoded}`;
        }
        // take a token as it is, refusing other characters
        else if (!TOKEN_CHARACTERS.test(value)) {
            const character = value.split("").find((each) => !TOKEN_CHARACTERS.test(each));
            throw new TypeError(`'${this.prefix}' carries tokens alone: found '${character}'`);
        }

        return `${this.prefix}${value}`;
    }

    /** Report whether a subprotocol is one of these values. */
    is(protocol: string): boolean {
        return protocol.startsWith(this.prefix);
    }

    /** Read the one value the headers' subprotocols offer, absent for none or several. */
    read(headers: Headers): string | undefined {
        // require one such subprotocol
        const values = offered(headers).filter((protocol) => this.is(protocol));
        const [value] = values;
        if (values.length !== 1 || value === undefined) {
            return undefined;
        }

        // take a token as it is
        const encoded = value.slice(this.prefix.length);
        if (this.encoding === "token") {
            return encoded;
        }

        // decode base64url, absent for an invalid one
        try {
            const bytes = Uint8Array.fromBase64(encoded, { alphabet: "base64url" });

            return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
            return undefined;
        }
    }

    /** Remove these subprotocols from headers, keeping the others the client offers. */
    remove(headers: Headers): void {
        // keep the other subprotocols, dropping the header once none remain
        const kept = offered(headers).filter((protocol) => !this.is(protocol));
        if (kept.length === 0) {
            headers.delete("sec-websocket-protocol");
        } else {
            headers.set("sec-websocket-protocol", kept.join(", "));
        }
    }
}

/** The bearer tokens clients offer as subprotocols. */
export const BearerProtocol = new HeaderProtocol(BEARER_PROTOCOL_PREFIX, "token");

/** A request's WebSocket upgrade (RFC 6455 4.1): the request and the subprotocols it offers. */
export class WebSocketUpgrade {
    /** The upgrade's request. */
    readonly request: Request;
    /** The subprotocols the client offers, in its order. */
    readonly protocols: readonly string[];

    /** Take an upgrade's request and its offered subprotocols. */
    private constructor(request: Request, protocols: readonly string[]) {
        this.request = request;
        this.protocols = protocols;
    }

    /** Read a request's WebSocket upgrade, absent for a plain request. */
    static of(request: Request): WebSocketUpgrade | undefined {
        // take a request asking to switch to a WebSocket
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            return undefined;
        }

        return new WebSocketUpgrade(request, offered(request.headers));
    }

    /** Describe the upgrade of a socket at a URL offering subprotocols, beside other headers. */
    static to(
        url: string,
        protocols: readonly string[],
        headers: Headers = new Headers(),
    ): WebSocketUpgrade {
        // ask to switch at the URL's HTTP form, offering the subprotocols
        const upgraded = new Headers(headers);
        upgraded.set("upgrade", "websocket");
        upgraded.set("connection", "Upgrade");
        if (protocols.length > 0) {
            upgraded.set("sec-websocket-protocol", protocols.join(", "));
        }
        const request = new Request(url.replace(/^ws/u, "http"), { headers: upgraded });

        return new WebSocketUpgrade(request, protocols);
    }

    /** The upgrade's end-to-end headers, without those a client writes itself for each upgrade. */
    forwarded(): Headers {
        const headers = new Headers(this.request.headers);
        for (const name of CLIENT_HEADERS) {
            headers.delete(name);
        }

        return headers;
    }
}

/** The client end of an in-memory connection, as a browser's WebSocket holds it. */
export class MemoryWebSocket implements RelaySocket {
    /** The state before the connection opens. */
    static readonly CONNECTING = 0;
    /** The state while the connection is open. */
    static readonly OPEN = 1;
    /** The state while the connection closes. */
    static readonly CLOSING = 2;
    /** The state once the connection closed. */
    static readonly CLOSED = 3;
    /** The state before the connection opens. */
    readonly CONNECTING = 0;
    /** The state while the connection is open. */
    readonly OPEN = 1;
    /** The state while the connection closes. */
    readonly CLOSING = 2;
    /** The state once the connection closed. */
    readonly CLOSED = 3;

    /** The URL the socket connects to. */
    readonly url: string;
    /** The extensions the server chose, none here. */
    readonly extensions = "";
    /** The bytes queued but not yet sent, none here since sends queue on the network. */
    readonly bufferedAmount = 0;
    /** The form binary messages arrive in: ArrayBuffers, as every client socket, or Blobs. */
    binaryType = "arraybuffer";
    /** The subprotocol the server chose. */
    protocol = "";
    /** The connection's state. */
    readyState: WebSocket["readyState"] = MemoryWebSocket.CONNECTING;
    /** Take the open. */
    onopen: ((event: Event) => unknown) | null = null;
    /** Take a message. */
    onmessage: ((event: MessageEvent) => unknown) | null = null;
    /** Take the close. */
    onclose: ((event: CloseEvent) => unknown) | null = null;
    /** Take a failure. */
    onerror: ((event: Event) => unknown) | null = null;
    /** Whether reading is stopped. */
    isPaused = false;
    /** The messages and the close that arrived while reading was stopped. */
    #unread: (() => void)[] = [];
    /** Send a message to the server's end. */
    readonly #send: (message: string | Uint8Array<ArrayBuffer>) => void;
    /** Close the connection from this end. */
    readonly #close: (code: number, reason: string) => void;
    /** The event target matching the active global Event family at construction time. */
    readonly #events = new EventTarget();

    /** Create a client's end of a connection over a network's send and close. */
    constructor(
        url: string,
        send: (message: string | Uint8Array<ArrayBuffer>) => void,
        close: (code: number, reason: string) => void,
    ) {
        // connect the socket's sends and close to the network
        this.url = url;
        this.#send = send;
        this.#close = close;
    }

    /** Take the open or a failure. */
    addEventListener(
        type: "open" | "error",
        listener: (event: Event) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take a message. */
    addEventListener(
        type: "message",
        listener: (event: MessageEvent) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take the close. */
    addEventListener(
        type: "close",
        listener: (event: CloseEvent) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take an event. */
    addEventListener(
        type: string,
        listener:
            | ((event: MessageEvent) => void)
            | ((event: CloseEvent) => void)
            | ((event: Event) => void),
        options?: AddEventListenerOptions,
    ): void {
        // hand the event to the listener
        this.#events.addEventListener(
            type,
            (event: Event) => {
                Reflect.apply(listener, this, [event]);
            },
            options,
        );
    }

    /** Send a message, refusing one before the connection opens. */
    send(message: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        // refuse a socket that is still connecting, and drop sends after the close
        if (this.readyState === MemoryWebSocket.CONNECTING) {
            throw new DOMException("the socket is still connecting", "InvalidStateError");
        } else if (this.readyState !== MemoryWebSocket.OPEN) {
            return;
        }

        // copy the message as text or bytes
        if (typeof message === "string") {
            this.#send(message);
        } else if (message instanceof Blob) {
            throw new TypeError("a simulated socket can only send text or bytes");
        } else if (ArrayBuffer.isView(message)) {
            this.#send(
                new Uint8Array(message.buffer, message.byteOffset, message.byteLength).slice(),
            );
        } else {
            this.#send(new Uint8Array(message).slice());
        }
    }

    /** Close the connection. */
    close(code?: typeof WebSocketClosure.normal, reason = ""): void {
        // close the socket while it is open or opening
        if (
            this.readyState === MemoryWebSocket.OPEN ||
            this.readyState === MemoryWebSocket.CONNECTING
        ) {
            this.readyState = MemoryWebSocket.CLOSING;
            this.#close(code ?? WebSocketClosure.noStatus, reason);
        }
    }

    /** Stop reading. */
    pause(): void {
        this.isPaused = true;
    }

    /** Read again, starting with what arrived meanwhile. */
    resume(): void {
        this.isPaused = false;
        while (!this.isPaused) {
            const read = this.#unread.shift();
            if (read === undefined) {
                break;
            }
            read();
        }
    }

    /** Open the socket with the server's chosen subprotocol. */
    opened(protocol: string): void {
        this.protocol = protocol;
        this.readyState = MemoryWebSocket.OPEN;
        this.#dispatch(new Event("open"), this.onopen);
    }

    /** Take a message from the server's end. */
    received(message: string | Uint8Array<ArrayBuffer>): void {
        // drop messages after the close, and leave others unread while paused
        if (this.readyState !== MemoryWebSocket.OPEN) {
            return;
        } else if (this.isPaused) {
            this.#unread.push(() => this.received(message));

            return;
        }

        // hand text over as is, and bytes in the socket's binary form
        const data =
            typeof message === "string"
                ? message
                : this.binaryType === "arraybuffer"
                  ? message.buffer
                  : new Blob([message]);
        this.#dispatch(new MessageEvent("message", { data }), this.onmessage);
    }

    /** End the socket, failing first for an abnormal close. */
    closed(code: number, reason: string): void {
        // end once, after the messages left unread while paused
        if (this.readyState === MemoryWebSocket.CLOSED) {
            return;
        } else if (this.isPaused) {
            this.#unread.push(() => this.closed(code, reason));

            return;
        }
        this.readyState = MemoryWebSocket.CLOSED;

        // report an abnormal close as a failure, then the close
        if (code === WebSocketClosure.abnormal) {
            this.#dispatch(new Event("error"), this.onerror);
        }
        const event = new CloseEvent("close", {
            code,
            reason,
            wasClean: code !== WebSocketClosure.abnormal,
        });
        this.#dispatch(event, this.onclose);
    }

    /** Dispatch an event to its listeners and its handler property. */
    #dispatch<Fired extends Event>(
        event: Fired,
        handler: ((event: Fired) => unknown) | null,
    ): void {
        handler?.(event);
        this.#events.dispatchEvent(event);
    }
}

/** ClientSocket that resolves and validates a public host before opening its WebSocket. */
export class HostWebSocket implements ClientSocket {
    /** The original requested URL. */
    readonly url: string;
    /** Underlying opened socket once DNS resolution passes. */
    #socket: ClientSocket | undefined;
    /** Current WebSocket readyState (CONNECTING=0, OPEN=1, CLOSING=2, CLOSED=3). */
    #state = 0;
    /** Event target dispatching lifecycle and message events. */
    readonly #events = new EventTarget();

    /** Resolve the host and open the underlying socket, failing closed if resolution is denied. */
    constructor(url: string, open: () => Promise<ClientSocket>) {
        this.url = url;
        void open().then(
            (socket) => {
                // close immediately if the caller already closed before resolution finished
                if (this.#state >= 2) {
                    socket.close();

                    return;
                }
                this.#socket = socket;
                socket.addEventListener("open", () => {
                    this.#events.dispatchEvent(new Event("open"));
                });
                socket.addEventListener("message", (event) => {
                    const data: unknown = event.data;
                    this.#events.dispatchEvent(
                        new MessageEvent("message", {
                            data,
                            origin: event.origin,
                            lastEventId: event.lastEventId,
                        }),
                    );
                });
                socket.addEventListener("error", () => {
                    this.#events.dispatchEvent(new Event("error"));
                });
                socket.addEventListener("close", (event) => {
                    this.#state = 3;
                    this.#events.dispatchEvent(
                        new CloseEvent("close", {
                            code: event.code,
                            reason: event.reason,
                            wasClean: event.wasClean,
                        }),
                    );
                });
            },
            (error: unknown) => {
                // notify listeners with the refusal or resolution reason unless already closed
                if (this.#state >= 2) {
                    return;
                }
                this.#state = 3;
                const reason = error instanceof Error ? error.message : String(error);
                this.#events.dispatchEvent(new Event("error"));
                this.#events.dispatchEvent(
                    new CloseEvent("close", { code: 1006, reason, wasClean: false }),
                );
            },
        );
    }

    /** The subprotocol chosen by the server once open. */
    get protocol(): string {
        return this.#socket?.protocol ?? "";
    }

    /** Current connection state. */
    get readyState(): number {
        return this.#socket?.readyState ?? this.#state;
    }

    /** Send a message on the open socket. */
    send(message: string | Uint8Array<ArrayBuffer>): void {
        if (this.#socket === undefined) {
            throw new DOMException("WebSocket is not open", "InvalidStateError");
        }
        this.#socket.send(message);
    }

    /** Close the socket, or finish closing immediately if DNS resolution is still running. */
    close(code?: typeof WebSocketClosure.normal, reason?: string): void {
        // forward to the opened socket when resolution has already finished
        if (this.#socket !== undefined) {
            this.#state = 2;
            this.#socket.close(code, reason);

            return;
        }

        // finish closing immediately while still resolving so waiting callers never hang
        if (this.#state >= 2) {
            return;
        }
        this.#state = 3;
        queueMicrotask(() => {
            this.#events.dispatchEvent(
                new CloseEvent("close", {
                    code: code ?? WebSocketClosure.normal,
                    reason: reason ?? "",
                    wasClean: true,
                }),
            );
        });
    }

    /** Take the open or a failure. */
    addEventListener(
        type: "open" | "error",
        listener: (event: Event) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take a message. */
    addEventListener(
        type: "message",
        listener: (event: MessageEvent) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take the close. */
    addEventListener(
        type: "close",
        listener: (event: CloseEvent) => void,
        options?: AddEventListenerOptions,
    ): void;
    /** Take an event. */
    addEventListener(
        type: string,
        listener:
            | ((event: MessageEvent) => void)
            | ((event: CloseEvent) => void)
            | ((event: Event) => void),
        options?: AddEventListenerOptions,
    ): void {
        // delegate to EventTarget so once and signal options work identically to MemoryWebSocket
        this.#events.addEventListener(
            type,
            (event: Event) => {
                Reflect.apply(listener, this, [event]);
            },
            options,
        );
    }
}

/** Read the subprotocols headers offer, in their order. */
function offered(headers: Headers): string[] {
    return (headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((protocol) => protocol.trim())
        .filter((protocol) => protocol.length > 0);
}
