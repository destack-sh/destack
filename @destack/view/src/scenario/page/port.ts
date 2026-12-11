import { type ClientSocket, MemoryWebSocket } from "@destack/environment";
import { type JsonObject, present, schema } from "@destack/schema";
import type { ObjectReference, ObjectTypeReference } from "@destack/sync";

/** A message from a framed page to the page that homes its space. */
type MemoryRequest =
    // sockets
    | {
          readonly kind: "open";
          readonly socket: number;
          readonly scope: string;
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
      };

/** A message from the page that homes a space to a framed page. */
type MemoryAnswer =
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

/** What a page serves the pages it frames: its scenario's globals and its space. */
export interface MemoryPortHost {
    /** The globals of the scenario the page shows, which a framed page shows with too. */
    readonly globals: JsonObject;
    /** Open a socket to a scope's home. */
    readonly socket: (scope: string, url: string, protocols: readonly string[]) => ClientSocket;
    /** Find the object a text names in the space. */
    readonly find: (
        type: ObjectTypeReference,
        text: string,
    ) => Promise<ObjectReference | undefined>;
}

/** The framing page's answer to a greeting, which carries the port. */
const MemoryWelcome = schema.object({
    /** The greeting it answers. */
    greeting: schema.literal("destack.memory.port"),
    /** The globals of the scenario the framing page shows. */
    globals: schema.jsonObject(),
});

/** A framed page's port to the page that homes its space, which its sockets and lookups cross. */
export class MemoryPort {
    /** The message a framed page greets its host with, and the host answers with the port. */
    static readonly greeting = "destack.memory.port";
    /** The globals of the scenario the framing page shows, which the framed page shows with too. */
    readonly globals: JsonObject;
    /** The port. */
    readonly #port: MessagePort;
    /** The open sockets, by number. */
    readonly #sockets = new Map<number, MemoryWebSocket>();
    /** The lookups awaiting their answer, by number. */
    readonly #requests = new Map<number, PromiseWithResolvers<ObjectReference | null>>();
    /** The number of the next socket or lookup. */
    #next = 0;

    /** Take the answers arriving on a port, with the framing page's globals. */
    constructor(port: MessagePort, globals: JsonObject) {
        // hand each answer to its socket or lookup
        this.globals = globals;
        this.#port = port;
        port.addEventListener("message", (event: MessageEvent<MemoryAnswer>) => {
            this.#answer(event.data);
        });
        port.start();
    }

    /** Ask the page framing this one at an origin for a port to its space, and wait for it. */
    static async join(window: Window, origin: string): Promise<MemoryPort> {
        // take the port and globals the framing page answers with, then greet it with no port of our own,
        //  which its frame's channel leaves to us
        const { promise, resolve } = Promise.withResolvers<MemoryPort>();
        const answered = new AbortController();
        const listener = (event: MessageEvent) => {
            const [port] = event.ports;
            const welcome = MemoryWelcome.safeParse(event.data);
            if (event.source === window.parent && welcome.success && port !== undefined) {
                answered.abort();
                resolve(new MemoryPort(port, welcome.data.globals));
            }
        };
        window.addEventListener("message", listener, { signal: answered.signal });
        window.parent.postMessage(MemoryPort.greeting, origin);

        return await promise;
    }

    /** Answer each framed page's greeting with what the page shows now, over a new port. */
    static host(window: Window, current: () => MemoryPortHost): void {
        // serve one end of a new channel, and hand the other to the greeting page at its origin
        const greeted = (event: MessageEvent) => {
            if (event.data === MemoryPort.greeting && event.source !== null) {
                const host = current();
                const { port1, port2 } = new MessageChannel();
                MemoryPort.#serve(port1, host);
                const welcome: schema.Infer<typeof MemoryWelcome> = {
                    greeting: MemoryPort.greeting,
                    globals: host.globals,
                };
                event.source.postMessage(welcome, {
                    targetOrigin: event.origin,
                    transfer: [port2],
                });
            }
        };
        window.addEventListener("message", greeted);
    }

    /** Serve a framed page's requests on a port, its sockets closing with the host's space. */
    static #serve(port: MessagePort, host: MemoryPortHost): void {
        // answer each request on the port
        const sockets = new Map<number, ClientSocket>();
        const post = (answer: MemoryAnswer) => port.postMessage(answer);
        port.addEventListener("message", (event: MessageEvent<MemoryRequest>) => {
            MemoryPort.#request(event.data, host, sockets, post);
        });
        port.start();
    }

    /** Open a socket to a scope's home through the port. */
    socket(scope: string, url: string, protocols: readonly string[]): ClientSocket {
        // number the socket, sending and closing through the port
        const socket = this.#next++;
        const opened = new MemoryWebSocket(
            url,
            (message) => this.#post({ kind: "send", socket, message }),
            (code, reason) => this.#post({ kind: "close", socket, code, reason }),
        );
        this.#sockets.set(socket, opened);
        this.#post({ kind: "open", socket, scope, url, protocols: [...protocols] });

        return opened;
    }

    /** Find the object a text names in the space through the port. */
    async find(type: ObjectTypeReference, text: string): Promise<ObjectReference | undefined> {
        // number the lookup, and wait for its answer
        const request = this.#next++;
        const answer = Promise.withResolvers<ObjectReference | null>();
        this.#requests.set(request, answer);
        this.#post({ kind: "find", request, type, text });

        return (await answer.promise) ?? undefined;
    }

    /** Post a request to the host. */
    #post(request: MemoryRequest): void {
        this.#port.postMessage(request);
    }

    /** Hand an answer to its socket or lookup. */
    #answer(answer: MemoryAnswer): void {
        // answer a lookup, or fail it with the host's refusal
        if (answer.kind === "found" || answer.kind === "refused") {
            const request = present(this.#requests.get(answer.request), "the lookup answered");
            this.#requests.delete(answer.request);
            if (answer.kind === "found") {
                request.resolve(answer.reference);
            } else {
                request.reject(new TypeError(answer.message));
            }
        }
        // pass a socket's open, message or close on, forgetting it once closed
        else {
            const socket = present(
                this.#sockets.get(answer.socket),
                "the socket the answer is for",
            );
            if (answer.kind === "opened") {
                socket.opened(answer.protocol);
            } else if (answer.kind === "received") {
                socket.received(answer.message);
            } else {
                socket.closed(answer.code, answer.reason);
                this.#sockets.delete(answer.socket);
            }
        }
    }

    /** Answer a framed page's request with the space's homes. */
    static #request(
        request: MemoryRequest,
        host: MemoryPortHost,
        sockets: Map<number, ClientSocket>,
        post: (answer: MemoryAnswer) => void,
    ): void {
        // open a socket, passing its open, messages and close back
        if (request.kind === "open") {
            const socket = host.socket(request.scope, request.url, request.protocols);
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
        // send on a socket
        else if (request.kind === "send") {
            present(sockets.get(request.socket), "the socket to send on").send(request.message);
        }
        // close a socket, unless its home closed it as the framed page did
        else if (request.kind === "close") {
            sockets.get(request.socket)?.close(request.code, request.reason);
        }
        // find an object, passing a failure back as a refusal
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
