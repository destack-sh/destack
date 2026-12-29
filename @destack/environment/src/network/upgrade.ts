import { Failure } from "@destack/error";
import type { ClientSocket, Network, RelaySocket } from "./network.ts";
import { WebSocketClosure, WebSocketUpgrade } from "./websocket.ts";

/** A WebSocket of the Workers runtime, which delivers messages once accepted. */
interface AcceptedSocket extends WebSocket {
    /** Start delivering messages to this end. */
    readonly accept: () => void;
}

/** The answer of the Workers runtime's fetch to an upgrade. */
interface UpgradeResponse extends Response {
    /** The opened socket, null where the server refused the upgrade. */
    readonly webSocket: AcceptedSocket | null;
}

/** A client socket a fetch opens with an upgrade's headers, as the Workers runtime sends them. */
export class UpgradeSocket implements RelaySocket {
    /** The URL it connects to. */
    readonly url: string;
    /** Whether reading is stopped, never in the Workers runtime. */
    readonly isPaused = false;
    /** The listeners of its events, from before it opens. */
    readonly #events = new EventTarget();
    /** The runtime's socket, absent until it opens. */
    #socket: AcceptedSocket | undefined;
    /** The subprotocol the server chose. */
    #protocol = "";
    /** Whether it closed, or closes as it opens. */
    #isClosed = false;

    /** Open a socket at a URL for a forwarded upgrade, sent through a fetch. */
    constructor(url: string, upgrade: Request, send: Network["fetch"]) {
        // take the upgrade's subprotocols and its other headers
        const forwarded = WebSocketUpgrade.of(upgrade);
        if (forwarded === undefined) {
            throw new TypeError("a forwarded socket opens for a WebSocket upgrade alone");
        }
        const { protocols } = forwarded;
        const { request } = WebSocketUpgrade.to(url, protocols, forwarded.forwarded());

        // open it, failing it as a browser's socket fails
        this.url = url;
        this.#open(request, send).catch((error: unknown) =>
            this.#fail(error instanceof Error ? error : new Error(String(error))),
        );
    }

    /** Open a network's sockets through its fetch. */
    static network(send: Network["fetch"]): Pick<Network, "websocket" | "forward"> {
        return {
            websocket: (url, protocols = []) =>
                new UpgradeSocket(url, WebSocketUpgrade.to(url, [protocols].flat()).request, send),
            forward: (upgrade, url) => new UpgradeSocket(url, upgrade, send),
        };
    }

    /** The subprotocol the server chose, empty before it opens. */
    get protocol(): string {
        return this.#protocol;
    }

    /** The connection's state. */
    get readyState(): number {
        return this.#isClosed
            ? WebSocket.CLOSED
            : (this.#socket?.readyState ?? WebSocket.CONNECTING);
    }

    /** Send a message, refused before it opens as a browser's socket refuses it. */
    send(message: string | Uint8Array<ArrayBuffer>): void {
        // refuse a message to a socket still opening
        if (this.#socket === undefined) {
            throw new DOMException("a message before the socket opened", "InvalidStateError");
        }
        this.#socket.send(message);
    }

    /** Close the connection, as it opens when it has not yet. */
    close(code: number = WebSocketClosure.normal, reason = ""): void {
        // leave a socket still opening to its answer
        if (this.#socket === undefined) {
            this.#isClosed = true;
        } else {
            this.#socket.close(code, reason);
        }
    }

    /** Read on, as the Workers runtime cannot stop reading. */
    pause(): void {}

    /** Read on. */
    resume(): void {}

    /** Take an event. */
    readonly addEventListener: ClientSocket["addEventListener"] = (
        type: string,
        listener:
            | ((event: MessageEvent) => void)
            | ((event: CloseEvent) => void)
            | ((event: Event) => void),
        options?: AddEventListenerOptions,
    ): void => {
        this.#events.addEventListener(
            type,
            (event) => {
                Reflect.apply(listener, this, [event]);
            },
            options,
        );
    };

    /** Send the upgrade, then relay the opened socket's events. */
    async #open(request: Request, send: Network["fetch"]): Promise<void> {
        // read the opened socket, failing on a refusal
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the Workers runtime's fetch answers an upgrade with its socket
        const response = (await send(request)) as UpgradeResponse;
        const socket = response.webSocket;
        if (socket === null) {
            // state the refusal's failure, or the status of an answer that opens nothing
            if (Failure.isFailed(response)) {
                this.#fail(Failure.error(await Failure.read(response)));
            } else {
                await response.body?.cancel();
                this.#fail(new Error(`the server answered with status '${response.status}'`));
            }

            return;
        }

        // relay its events, taking binary messages as ArrayBuffers
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", (event: MessageEvent<unknown>) => {
            this.#events.dispatchEvent(new MessageEvent("message", { data: event.data }));
        });
        socket.addEventListener("close", ({ code, reason, wasClean }) => {
            this.#end(new CloseEvent("close", { code, reason, wasClean }));
        });
        socket.addEventListener("error", () => {
            this.#events.dispatchEvent(new Event("error"));
        });
        socket.accept();

        // close one its owner closed meanwhile, else tell that it opened
        this.#socket = socket;
        this.#protocol = response.headers.get("sec-websocket-protocol") ?? "";
        if (this.#isClosed) {
            socket.close(WebSocketClosure.normal);
        } else {
            this.#events.dispatchEvent(new Event("open"));
        }
    }

    /** Tell of a failure, then of the close without a close frame. */
    #fail(error: Error): void {
        this.#events.dispatchEvent(new ErrorEvent("error", { message: error.message, error }));
        this.#end(new CloseEvent("close", { code: WebSocketClosure.abnormal }));
    }

    /** Close it for its listeners. */
    #end(event: CloseEvent): void {
        this.#isClosed = true;
        this.#events.dispatchEvent(event);
    }
}
