import { type ClientSocket, MemoryWebSocket } from "@destack/environment";
import { type JsonObject, present, schema } from "@destack/schema";
import type { ObjectReference, ObjectTypeReference } from "@destack/sync";

/** A message from a framed page to the framing page. */
type MemoryRequest =
    // sockets
    | {
          readonly kind: "open";
          readonly socket: number;
          readonly url: string;
          readonly protocols: readonly string[];
      }
    | {
          readonly kind: "send";
          readonly socket: number;
          readonly message: string | Uint8Array<ArrayBuffer>;
      }
    | {
          readonly kind: "close";
          readonly socket: number;
          readonly code: number;
          readonly reason: string;
      }

    // lookups
    | {
          readonly kind: "find";
          readonly request: number;
          readonly type: ObjectTypeReference;
          readonly text: string;
      }

    // failures
    | { readonly kind: "fail"; readonly message: string };

/** A message from the framing page to a framed page. */
type MemoryResponse =
    // sockets
    | { readonly kind: "opened"; readonly socket: number; readonly protocol: string }
    | {
          readonly kind: "received";
          readonly socket: number;
          readonly message: string | Uint8Array<ArrayBuffer>;
      }
    | {
          readonly kind: "closed";
          readonly socket: number;
          readonly code: number;
          readonly reason: string;
      }

    // lookups
    | {
          readonly kind: "found";
          readonly request: number;
          readonly reference: ObjectReference | null;
      }
    | { readonly kind: "refused"; readonly request: number; readonly message: string };

/** The scenario globals and the space that a page serves to the pages in its frames. */
export interface MemoryPortHost {
    /** The globals of the scenario on the framing page. */
    readonly globals: JsonObject;
    /** The channel of the framing page's device, which the framed pages read through. */
    readonly channel: string;
    /** Open a socket to the home of the scope its URL's path names. */
    readonly socket: (url: string, protocols: readonly string[]) => ClientSocket;
    /** Find an object of a type by its text in the space. */
    readonly find: (
        type: ObjectTypeReference,
        text: string,
    ) => Promise<ObjectReference | undefined>;
    /** Report a failure of a framed page, such as one that cannot start. */
    readonly fail: (message: string) => void;
}

/** The framing page's reply to a greeting, sent with the port. */
const MemoryWelcome = schema.object({
    /** The greeting. */
    greeting: schema.literal("destack.memory.port"),
    /** The globals of the scenario on the framing page. */
    globals: schema.jsonObject(),
    /** The channel of the framing page's device. */
    channel: schema.string().min(1),
});

/** A framed page's port to the framing page, which homes the space. */
export class MemoryPort {
    /** The greeting a framed page sends to ask for a port. */
    static readonly greeting = "destack.memory.port";
    /** The globals of the scenario on the framing page. */
    readonly globals: JsonObject;
    /** The channel of the framing page's device, null on another origin, which has its own. */
    readonly channel: string | null;
    /** The port. */
    readonly #port: MessagePort;
    /** The open sockets, by number. */
    readonly #sockets = new Map<number, MemoryWebSocket>();
    /** The lookups that wait for a response, by number. */
    readonly #requests = new Map<number, PromiseWithResolvers<ObjectReference | null>>();
    /** The number of the next socket or lookup. */
    #next = 0;

    /** Receive the responses on a port, with the globals and the device of the framing page. */
    constructor(port: MessagePort, globals: JsonObject, channel: string | null) {
        // pass each response to its socket or lookup
        this.globals = globals;
        this.channel = channel;
        this.#port = port;
        port.addEventListener("message", (event: MessageEvent<MemoryResponse>) => {
            this.#receive(event.data);
        });
        port.start();
    }

    /** Greet the framing page at an origin, and wait for its port. */
    static async join(window: Window, origin: string): Promise<MemoryPort> {
        // wait for the welcome from the parent window with a port
        const { promise, resolve } = Promise.withResolvers<MemoryPort>();
        const welcomed = new AbortController();
        const listener = (event: MessageEvent) => {
            const [port] = event.ports;
            const welcome = MemoryWelcome.safeParse(event.data);
            if (event.source === window.parent && welcome.success && port !== undefined) {
                // share the framing page's device only within its origin, as browsers scope devices
                welcomed.abort();
                const isShared = event.origin === window.location.origin;
                const channel = isShared ? welcome.data.channel : null;
                resolve(new MemoryPort(port, welcome.data.globals, channel));
            }
        };
        window.addEventListener("message", listener, { signal: welcomed.signal });

        // send the greeting without a port, since the framing page creates the channel
        window.parent.postMessage(MemoryPort.greeting, origin);

        return await promise;
    }

    /** Welcome each framed page with a new port to the current scenario of the page. */
    static host(window: Window, current: () => MemoryPortHost): void {
        // serve one end of a new channel, and send the other end to the greeting page
        const greeted = (event: MessageEvent) => {
            if (event.data === MemoryPort.greeting && event.source !== null) {
                const host = current();
                const { port1, port2 } = new MessageChannel();
                MemoryPort.#serve(port1, host);
                const welcome: schema.Infer<typeof MemoryWelcome> = {
                    greeting: MemoryPort.greeting,
                    globals: host.globals,
                    channel: host.channel,
                };
                event.source.postMessage(welcome, {
                    targetOrigin: event.origin,
                    transfer: [port2],
                });
            }
        };
        window.addEventListener("message", greeted);
    }

    /** Serve the requests of a framed page on a port. */
    static #serve(port: MessagePort, host: MemoryPortHost): void {
        // respond to each request
        const sockets = new Map<number, ClientSocket>();
        const post = (response: MemoryResponse) => port.postMessage(response);
        port.addEventListener("message", (event: MessageEvent<MemoryRequest>) => {
            MemoryPort.#respond(event.data, host, sockets, post);
        });
        port.start();
    }

    /** Report the framed page's failure to the framing page. */
    fail(error: unknown): void {
        this.#post({ kind: "fail", message: String(error) });
    }

    /** Open a socket to the home of the scope its URL's path names, through the port. */
    socket(url: string, protocols: readonly string[]): ClientSocket {
        // number the socket, and send and close through the port
        const socket = this.#next++;
        const opened = new MemoryWebSocket(
            url,
            (message) => this.#post({ kind: "send", socket, message }),
            (code, reason) => this.#post({ kind: "close", socket, code, reason }),
        );
        this.#sockets.set(socket, opened);
        this.#post({ kind: "open", socket, url, protocols: [...protocols] });

        return opened;
    }

    /** Find an object of a type by its text in the space, through the port. */
    async find(type: ObjectTypeReference, text: string): Promise<ObjectReference | undefined> {
        // number the lookup, and wait for the response
        const request = this.#next++;
        const response = Promise.withResolvers<ObjectReference | null>();
        this.#requests.set(request, response);
        this.#post({ kind: "find", request, type, text });

        return (await response.promise) ?? undefined;
    }

    /** Post a request to the framing page. */
    #post(request: MemoryRequest): void {
        this.#port.postMessage(request);
    }

    /** Pass a response to its socket or lookup. */
    #receive(response: MemoryResponse): void {
        // resolve a lookup, or reject the lookup on a refusal
        if (response.kind === "found" || response.kind === "refused") {
            const request = present(this.#requests.get(response.request), "the lookup");
            this.#requests.delete(response.request);
            if (response.kind === "found") {
                request.resolve(response.reference);
            } else {
                request.reject(new TypeError(response.message));
            }
        }
        // pass an open, a message or a close to the socket, and forget a closed socket
        else {
            const socket = present(this.#sockets.get(response.socket), "the socket");
            if (response.kind === "opened") {
                socket.opened(response.protocol);
            } else if (response.kind === "received") {
                socket.received(response.message);
            } else {
                socket.closed(response.code, response.reason);
                this.#sockets.delete(response.socket);
            }
        }
    }

    /** Respond to a request of a framed page from the space. */
    static #respond(
        request: MemoryRequest,
        host: MemoryPortHost,
        sockets: Map<number, ClientSocket>,
        post: (response: MemoryResponse) => void,
    ): void {
        // open a socket, and post each open, message and close back
        if (request.kind === "open") {
            const socket = host.socket(request.url, request.protocols);
            const number = request.socket;
            sockets.set(number, socket);
            socket.addEventListener("open", () =>
                post({ kind: "opened", socket: number, protocol: socket.protocol }),
            );
            socket.addEventListener("message", (event: MessageEvent<string | ArrayBuffer>) => {
                const { data } = event;
                const message = typeof data === "string" ? data : new Uint8Array(data);
                post({ kind: "received", socket: number, message });
            });
            socket.addEventListener("close", (event: CloseEvent) => {
                sockets.delete(number);
                post({ kind: "closed", socket: number, code: event.code, reason: event.reason });
            });
        }
        // send on a socket, unless the home closed the socket first
        else if (request.kind === "send") {
            sockets.get(request.socket)?.send(request.message);
        }
        // close a socket, unless the home closed the socket first
        else if (request.kind === "close") {
            sockets.get(request.socket)?.close(request.code, request.reason);
        }
        // report the framed page's failure
        else if (request.kind === "fail") {
            host.fail(request.message);
        }
        // find an object, and post a failure back as a refusal
        else {
            const { request: number } = request;
            host.find(request.type, request.text).then(
                (reference) =>
                    post({ kind: "found", request: number, reference: reference ?? null }),
                (error: unknown) =>
                    post({ kind: "refused", request: number, message: String(error) }),
            );
        }
    }
}
