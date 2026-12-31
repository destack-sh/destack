import { waitAborted } from "../clock/wait.ts";
import { NetworkError } from "./error.ts";
import type { WebSocketClosure } from "./websocket.ts";
import {
    type ConnectOptions,
    HostAddress,
    type SocketAddress,
    type Socket,
} from "./socket/socket.ts";

/** The null body statuses of the Fetch standard, for which Chromium still gives a stream. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/** How often a worker without link events reads its link, 1 s, one boolean each time. */
const LINK_MILLISECONDS = 1000;

/** A TLS client certificate a request presents (RFC 8705). */
export interface ClientCertificate {
    /** The certificate chain in PEM. */
    readonly certificate: string;
    /** The private key in PEM. */
    readonly privateKey: string;
}

/** How a request is sent. */
export interface FetchOptions {
    /** The client certificate to present, for an mTLS origin. */
    readonly certificate?: ClientCertificate;
    /** The Unix socket to send through in place of the URL's host, as a local listener's. */
    readonly unix?: string;
    /** Whether to decode a response's content encoding, true by default, as Bun's fetch has it. */
    readonly decompress?: boolean;
    /** Whether to refuse a host resolving into this computer or a private network. */
    readonly isPublicOnly?: boolean;
}

/** How a WebSocket opens. */
export interface WebSocketOptions {
    /** Whether to refuse a host resolving into this computer or a private network. */
    readonly isPublicOnly?: boolean;
}

/** A WebSocket a client opened, its binary messages arriving as ArrayBuffers. */
export interface ClientSocket {
    /** The URL it connects to. */
    readonly url: string;
    /** The subprotocol the server chose. */
    readonly protocol: string;
    /** The connection's state, from connecting at 0 to closed at 3. */
    readonly readyState: number;
    /** Send a message. */
    readonly send: (message: string | Uint8Array<ArrayBuffer>) => void;
    /** Close the connection normally, as a browser lets a client close it. */
    readonly close: (code?: typeof WebSocketClosure.normal, reason?: string) => void;
    /** Take the open, a failure, a message or the close. */
    readonly addEventListener: {
        (
            type: "open" | "error",
            listener: (event: Event) => void,
            options?: AddEventListenerOptions,
        ): void;
        (
            type: "message",
            listener: (event: MessageEvent) => void,
            options?: AddEventListenerOptions,
        ): void;
        (
            type: "close",
            listener: (event: CloseEvent) => void,
            options?: AddEventListenerOptions,
        ): void;
    };
}

/** A client socket whose reading can stop, which makes its server wait. */
export interface RelaySocket extends ClientSocket {
    /** Whether reading is stopped. */
    readonly isPaused: boolean;
    /** Stop reading, though messages already read may still arrive. */
    readonly pause: () => void;
    /** Read again. */
    readonly resume: () => void;
}

/** The browser types that Bun leaves out. */
declare global {
    /** The browser's navigator, which Bun's types leave without its link state. */
    interface Navigator {
        /** Whether the browser's link is up. */
        readonly onLine: boolean;
    }
}

/** The network an environment reaches other origins through. */
export interface Network {
    /** The origin a page sends its requests from, absent outside a page. */
    readonly origin: string | undefined;
    /** Send a request and answer its response. */
    readonly fetch: (request: Request, options?: FetchOptions) => Promise<Response>;
    /** Open a connection to a host and port, such as an SMTP server's, or to a Unix socket. */
    readonly connect: (address: SocketAddress, options?: ConnectOptions) => Socket;
    /** Open a WebSocket to a URL, offering subprotocols. */
    readonly websocket: (
        url: string,
        protocols?: string | readonly string[],
        options?: WebSocketOptions,
    ) => ClientSocket;
    /** Open a WebSocket to a URL as a forwarded upgrade, sending its subprotocols and headers. */
    readonly forward: (upgrade: Request, url: string) => RelaySocket;
    /** Read the addresses a host name resolves to, an address literal as itself. */
    readonly resolve: (hostname: string) => Promise<readonly string[]>;
    /** Settle once the link comes back, as the web's `online` event fires, or once aborted. */
    readonly online: (signal: AbortSignal) => Promise<void>;
    /** Settle once the link goes down, as the web's `offline` event fires, or once aborted. */
    readonly offline: (signal: AbortSignal) => Promise<void>;
    /** Whether the link is up, as the web's `navigator.onLine` reads. */
    readonly isOnline: boolean;
}

/** The platform's WebSocket as a client socket. */
export class SystemSocket implements ClientSocket {
    /** The platform's socket. */
    readonly #socket: WebSocket;

    /** Wrap the platform's socket, taking binary messages as ArrayBuffers. */
    constructor(socket: WebSocket) {
        this.#socket = socket;
        this.#socket.binaryType = "arraybuffer";
    }

    /** The URL it connects to. */
    get url(): string {
        return this.#socket.url;
    }

    /** The subprotocol the server chose. */
    get protocol(): string {
        return this.#socket.protocol;
    }

    /** The connection's state. */
    get readyState(): number {
        return this.#socket.readyState;
    }

    /** Send a message. */
    send(message: string | Uint8Array<ArrayBuffer>): void {
        this.#socket.send(message);
    }

    /** Close the connection. */
    close(code?: number, reason?: string): void {
        this.#socket.close(code, reason);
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
        type: "open" | "error" | "message" | "close",
        listener:
            | ((event: MessageEvent) => void)
            | ((event: CloseEvent) => void)
            | ((event: Event) => void),
        options?: AddEventListenerOptions,
    ): void {
        // hand the event to the listener
        this.#socket.addEventListener(
            type,
            (event: Event) => {
                Reflect.apply(listener, this, [event]);
            },
            options,
        );
    }
}

/** Networks. */
export const Network: {
    readonly system: Network;
    readonly browser: Network;
    readonly requirePublic: (
        network: Pick<Network, "resolve">,
        hostname: string,
    ) => Promise<string>;
} = {
    /** Resolve a host name to its first address, refusing one resolving into a private network. */
    async requirePublic(network, hostname) {
        // refuse a name without addresses, or with one in this computer or a private network
        const addresses = await network.resolve(hostname);
        const [first] = addresses;
        const internal = addresses.find((address) => !HostAddress.isPublic(address));
        if (first === undefined || internal !== undefined) {
            throw NetworkError.of(
                "ADDRESS_PRIVATE_DENIED",
                `host '${hostname}' is forbidden: resolves to '${internal ?? "no address"}', outside the public network`,
            );
        }

        return first;
    },

    /** The web's network on every target: fetch and WebSockets, refusing what only hosts have. */
    system: {
        origin: undefined,
        fetch: async (request, options) => {
            // refuse keeping a response's encoding, which the web's fetch always decodes
            if (options?.decompress === false) {
                throw NetworkError.of(
                    "OPERATION_UNSUPPORTED",
                    "keeping a response's encoding outside a host network is not supported",
                );
            }
            refuseUnsendable(request, options);

            return fetch(request);
        },
        connect: () => {
            throw NetworkError.of(
                "OPERATION_UNSUPPORTED",
                "a socket connection outside a host network is not supported",
            );
        },
        websocket: (url, protocols) =>
            new SystemSocket(
                new WebSocket(
                    url,
                    typeof protocols === "string" ? protocols : [...(protocols ?? [])],
                ),
            ),
        forward: () => {
            throw NetworkError.of(
                "OPERATION_UNSUPPORTED",
                "a forwarded WebSocket outside a host network is not supported",
            );
        },
        resolve: () => {
            throw NetworkError.of(
                "OPERATION_UNSUPPORTED",
                "resolving a host name outside a host network is not supported",
            );
        },
        online: (signal) => waitAborted(signal),
        offline: (signal) => waitAborted(signal),
        isOnline: true,
    },

    /** The web's network in a browser, holding a request's signal until its body ends. */
    browser: {
        get origin() {
            return location.origin;
        },
        fetch: async (request, options) => {
            // read a network error, a TypeError from the browser's fetch, as its peer being unavailable
            const response = await Network.system
                .fetch(request, options)
                .catch((error: unknown) => {
                    if (error instanceof TypeError && !request.signal.aborted) {
                        throw NetworkError.of(
                            "FETCH_UNAVAILABLE",
                            `address '${request.url}' is unavailable: ${error.message}`,
                            { cause: error },
                        );
                    }
                    throw error;
                });

            // answer a response without a body as it is
            if (response.body === null || NULL_BODY_STATUSES.has(response.status)) {
                return response;
            }

            // read the body through the request's signal, holding it alive for WebKit
            const { signal } = request;
            const body = response.body.pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                    transform: (chunk, controller) => {
                        signal.throwIfAborted();
                        controller.enqueue(chunk);
                    },
                }),
            );

            // rebuild the response around the body with its URL, redirect and type
            const rebuilt = new Response(body, response);
            const { url, redirected, type } = response;
            Object.defineProperties(rebuilt, {
                url: { value: url },
                redirected: { value: redirected },
                type: { value: type },
            });

            return rebuilt;
        },
        connect: (address, options) => Network.system.connect(address, options),
        websocket: (url, protocols) => Network.system.websocket(url, protocols),
        forward: (upgrade, url) => Network.system.forward(upgrade, url),
        resolve: (hostname) => Network.system.resolve(hostname),
        online: (signal) => waitLink("online", signal),
        offline: (signal) => waitLink("offline", signal),
        get isOnline() {
            return navigator.onLine;
        },
    },
};

/** Wait for the global scope's next link change, or until aborted. */
async function waitLink(change: "online" | "offline", signal: AbortSignal): Promise<void> {
    // settle at once for an aborted signal
    if (signal.aborted) {
        return;
    }

    // settle at whichever comes first, listening no longer
    const { promise, resolve } = Promise.withResolvers<void>();
    const ended = new AbortController();
    globalThis.addEventListener(change, () => resolve(), { signal: ended.signal });
    signal.addEventListener("abort", () => resolve(), { signal: ended.signal });

    // read the link itself in a Chromium worker, which has no such events
    let isOnline = navigator.onLine;
    const reading =
        `on${change}` in globalThis
            ? undefined
            : setInterval(() => {
                  const wasOnline = isOnline;
                  isOnline = navigator.onLine;
                  if (isOnline !== wasOnline && isOnline === (change === "online")) {
                      resolve();
                  }
              }, LINK_MILLISECONDS);
    await promise;
    clearInterval(reading);
    ended.abort();
}

/** Refuse a request the web's fetch cannot send as its options ask. */
function refuseUnsendable(request: Request, options: FetchOptions | undefined): void {
    // refuse a client certificate or a Unix socket, which only a host network sends with
    if (options?.certificate !== undefined || options?.unix !== undefined) {
        throw NetworkError.of(
            "OPERATION_UNSUPPORTED",
            "a client certificate or a Unix socket outside a host network is not supported",
        );
    }

    // refuse a private host by its name
    const { hostname } = new URL(request.url);
    if (options?.isPublicOnly === true && !HostAddress.isPublic(hostname)) {
        throw NetworkError.of(
            "ADDRESS_PRIVATE_DENIED",
            `host '${hostname}' is forbidden: outside the public network`,
        );
    }
}
