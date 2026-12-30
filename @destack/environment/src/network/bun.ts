import { checkServerIdentity } from "node:tls";
import {
    type ClientSocket,
    type FetchOptions,
    Network,
    type RelaySocket,
    SystemSocket,
    type WebSocketOptions,
} from "./network.ts";
import { NetworkError } from "./error.ts";
import {
    type ConnectOptions,
    HostAddress,
    type Socket,
    type SocketAddress,
} from "./socket/socket.ts";
import { copyRequest } from "./request.ts";
import { HostWebSocket, WebSocketUpgrade } from "./websocket.ts";
import { waitAborted } from "../clock/wait.ts";
import { connectError, connectSocket, resolveHostname } from "./socket/bun.ts";

/** Bun's network: the web's, with client certificates, Unix sockets, TCP and proxied WebSockets. */
export class BunNetwork implements Network {
    /** The origin the network serves, none for a host's own network. */
    readonly origin = undefined;
    /** The process's environment variables, which name the proxies WebSockets open through. */
    readonly #variables: Readonly<Record<string, string | undefined>>;

    /** Open the network with the variables naming its proxies, as Bun's fetch reads them. */
    constructor(variables: Readonly<Record<string, string | undefined>>) {
        this.#variables = variables;
    }

    /** Send a request, presenting a client certificate and through a Unix socket when given. */
    async fetch(request: Request, options?: FetchOptions): Promise<Response> {
        // present the certificate, send through the socket, and pass the encoding given
        const { certificate, unix, decompress, isPublicOnly } = options ?? {};
        const presented =
            certificate === undefined
                ? {}
                : { cert: certificate.certificate, key: certificate.privateKey };
        const sent = {
            ...(unix === undefined ? {} : { unix }),
            ...(decompress === undefined ? {} : { decompress }),
        };
        if (isPublicOnly !== true) {
            return await this.#send(request, { ...sent, tls: presented });
        }

        // send a public host's request to the address checked, under its name for the host header and the certificate
        const url = new URL(request.url);
        const address = await Network.requirePublic(this, url.hostname);
        const pinned = new URL(request.url);
        pinned.hostname = address.includes(":") ? `[${address}]` : address;
        const headers = new Headers(request.headers);
        headers.set("host", url.host);

        return await this.#send(copyRequest(request, { headers }, pinned.href), {
            ...sent,
            tls: {
                ...presented,
                serverName: url.hostname,
                checkServerIdentity: (_host, peer) => checkServerIdentity(url.hostname, peer),
            },
        });
    }

    /** Send a request through Bun's fetch, refused where nothing listens. */
    async #send(request: Request, options: BunFetchRequestInit): Promise<Response> {
        try {
            return await fetch(request, options);
        } catch (error) {
            const address = options.unix ?? new URL(request.url).host;
            throw error instanceof Error ? connectError(error, address) : error;
        }
    }

    /** Connect a TCP socket to an address. */
    connect(address: SocketAddress, options?: ConnectOptions): Socket {
        return connectSocket(address, options);
    }

    /** Open a WebSocket at a URL, offering subprotocols and optional public-only enforcement. */
    websocket(
        url: string,
        protocols?: string | readonly string[],
        options?: WebSocketOptions,
    ): ClientSocket {
        // open directly when public-only enforcement is not requested
        const list = typeof protocols === "string" ? [protocols] : [...(protocols ?? [])];
        if (options?.isPublicOnly !== true) {
            return this.#open(url, { protocols: list });
        }

        // refuse non-public literals synchronously, then verify DNS resolution before dialing
        const parsed = new URL(url);
        if (!HostAddress.isPublic(parsed.hostname)) {
            throw NetworkError.of(
                "ADDRESS_PRIVATE_DENIED",
                `host '${parsed.hostname}' is forbidden: outside the public network`,
            );
        }

        return new HostWebSocket(url, async () => {
            // resolve once, refuse private addresses, and pin the connection to the verified IP
            const address = await Network.requirePublic(this, parsed.hostname);
            const pinned = new URL(url);
            pinned.hostname = address.includes(":") ? `[${address}]` : address;

            return this.#open(pinned.href, {
                protocols: list,
                headers: { host: parsed.host },
                tls: {
                    serverName: parsed.hostname,
                    checkServerIdentity: (_host, peer) =>
                        checkServerIdentity(parsed.hostname, peer),
                },
            });
        });
    }

    /** Open a WebSocket at a URL as a forwarded upgrade, with its headers. */
    forward(upgrade: Request, url: string): RelaySocket {
        // offer the upgrade's subprotocols, and send its other headers as Bun's client allows
        const forwarded = WebSocketUpgrade.of(upgrade);
        if (forwarded === undefined) {
            throw new TypeError("a forwarded socket opens for a WebSocket upgrade alone");
        }

        return this.#open(url, {
            protocols: forwarded.protocols,
            headers: Object.fromEntries(forwarded.forwarded()),
        });
    }

    /** Resolve a hostname to its addresses. */
    resolve(hostname: string): Promise<readonly string[]> {
        return resolveHostname(hostname);
    }

    /** Whether the link is up, always for a host. */
    readonly isOnline = true;

    /** Wait until aborted, as a host stays online. */
    online(signal: AbortSignal): Promise<void> {
        return waitAborted(signal);
    }

    /** Wait until aborted, as a host stays online. */
    offline(signal: AbortSignal): Promise<void> {
        return waitAborted(signal);
    }

    /** Open a WebSocket through the proxy the variables give its URL, as Bun's fetch does. */
    #open(
        url: string,
        options: {
            readonly protocols: readonly string[];
            readonly headers?: Record<string, string>;
            readonly tls?: {
                readonly serverName: string;
                readonly checkServerIdentity: (
                    host: string,
                    peer: Parameters<typeof checkServerIdentity>[1],
                ) => ReturnType<typeof checkServerIdentity>;
            };
        },
    ): RelaySocket {
        // construct with Bun's options form, which the web's WebSocket type leaves out
        const proxy = proxyOf(new URL(url), this.#variables);
        const opened: unknown = Reflect.construct(WebSocket, [
            url,
            {
                protocols: [...options.protocols],
                ...(options.headers === undefined ? {} : { headers: options.headers }),
                ...(options.tls === undefined ? {} : { tls: options.tls }),
                ...(proxy === undefined ? {} : { proxy }),
            },
        ]);
        if (!isBunSocket(opened)) {
            throw new TypeError("Bun's WebSocket constructor returned no WebSocket");
        }

        return new BunRelaySocket(opened);
    }
}

/** Bun's WebSocket as a client socket whose reading can stop. */
class BunRelaySocket extends SystemSocket implements RelaySocket {
    /** Bun's socket. */
    readonly #socket: Bun.WebSocket;

    /** Wrap Bun's socket. */
    constructor(socket: WebSocket & Bun.WebSocket) {
        super(socket);
        this.#socket = socket;
    }

    /** Whether reading is stopped. */
    get isPaused(): boolean {
        return this.#socket.isPaused;
    }

    /** Stop reading, so the server's sends wait for a drain. */
    pause(): void {
        this.#socket.pause();
    }

    /** Read again. */
    resume(): void {
        this.#socket.resume();
    }
}

/** Check whether a value is Bun's WebSocket, which has more than the web's. */
function isBunSocket(value: unknown): value is WebSocket & Bun.WebSocket {
    return value instanceof WebSocket && "pause" in value;
}

/** Read a URL's proxy: `HTTP_PROXY` for `ws:`, `HTTPS_PROXY` for `wss:`, minus `NO_PROXY`. */
function proxyOf(
    url: URL,
    variables: Readonly<Record<string, string | undefined>>,
): string | undefined {
    // read the variable of the URL's scheme, either case
    const name = url.protocol === "wss:" ? "https_proxy" : "http_proxy";
    const proxy = variables[name] ?? variables[name.toUpperCase()];
    if (proxy === undefined || proxy === "") {
        return undefined;
    }

    // leave a host that `NO_PROXY` lists, by exact name or domain suffix, or every host for `*`
    const excluded = (variables["no_proxy"] ?? variables["NO_PROXY"] ?? "")
        .split(",")
        .map((entry) => entry.trim().replace(/^\./u, "").toLowerCase())
        .filter((entry) => entry !== "");
    const host = url.hostname.toLowerCase();
    const isExcluded = excluded.some(
        (entry) => entry === "*" || host === entry || host.endsWith(`.${entry}`),
    );

    return isExcluded ? undefined : proxy;
}
