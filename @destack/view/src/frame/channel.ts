import { present } from "@destack/schema";
import { ViewError } from "../error/error.ts";
import {
    FRAME_METHODS,
    FRAME_FORMAT,
    FrameConnect,
    FrameFailure,
    FrameMessage,
    FrameMethod,
    type FrameMethodFrom,
    type FrameMethodName,
    type FrameParameters,
    type FrameResult,
    type FrameSide,
} from "./method.ts";

/** The side across a frame's channel from a side. */
type Across<Side extends FrameSide> = Side extends "frame" ? "shell" : "frame";

/** The handlers of the methods the side across calls, each answering its request. */
export type FrameHandlers<Side extends FrameSide> = {
    readonly [Name in FrameMethodFrom<Across<Side>>]: (
        parameters: FrameParameters<Name>,
    ) => FrameResult<Name> | Promise<FrameResult<Name>> | void;
};

/** A request waiting for its answer. */
interface Waiting {
    /** The method it calls. */
    readonly method: FrameMethodName;
    /** Settle it with the method's answer. */
    readonly resolve: (result: unknown) => void;
    /** Settle it with a failure. */
    readonly reject: (error: Error) => void;
}

/** One side of a frame's private channel, which calls the other side and handles its calls. */
export class FrameChannel<Side extends FrameSide> {
    /** The port to the other side. */
    readonly #port: MessagePort;
    /** The handlers of the other side's calls, by method. */
    readonly #handlers: Readonly<Record<string, (parameters: unknown) => unknown>>;
    /** The requests waiting for their answers, by number. */
    readonly #waiting = new Map<number, Waiting>();
    /** The number of the next request. */
    #next = 0;

    /** Open a side of a channel on its port until the signal aborts. */
    constructor(port: MessagePort, handlers: FrameHandlers<Side>, signal: AbortSignal) {
        // take each handler by its method's name, which its parameters' schema matches
        this.#port = port;
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each handler takes its method's parsed parameters
        this.#handlers = handlers as Readonly<Record<string, (parameters: unknown) => unknown>>;

        // receive the other side's messages
        port.addEventListener("message", (event) => void this.#receive(event.data), { signal });
        port.start();

        // close the port on abort, failing the requests still waiting
        signal.addEventListener(
            "abort",
            () => {
                port.close();
                for (const waiting of this.#waiting.values()) {
                    waiting.reject(new Error(`request '${waiting.method}' failed: frame closed`));
                }
                this.#waiting.clear();
            },
            { once: true },
        );
    }

    /** Open the frame's side: send the shell a port at its origin, and answer its calls on it. */
    static open(
        shell: string,
        handlers: FrameHandlers<"frame">,
        signal: AbortSignal,
    ): FrameChannel<"frame"> {
        // send the other end of a new channel to the shell, at its origin alone
        const { port1, port2 } = new MessageChannel();
        const connect: FrameConnect = { destack: "frame.connect", format: FRAME_FORMAT.tag };
        window.parent.postMessage(connect, shell, [port2]);

        return new FrameChannel(port1, handlers, signal);
    }

    /** Accept each channel a frame's app opens from its first origin, handing over each failure. */
    static accept(
        element: HTMLIFrameElement,
        handlers: FrameHandlers<"shell">,
        signal: AbortSignal,
        opened: (channel: FrameChannel<"shell">) => void,
        failed: (failure: Error) => void,
    ): void {
        // close each channel as the next opens, and take connects from the first origin alone
        let closing: AbortController | undefined;
        let origin: string | undefined;
        const listener = (event: MessageEvent<unknown>) => {
            // take only the connects and failures of the frame's window
            const [port] = event.ports;
            const failure = FrameFailure.safeParse(event.data);
            if (
                event.source !== element.contentWindow ||
                (port === undefined && !failure.success)
            ) {
                return;
            }

            // pin the origin of the first, which the open path's redirect chose
            origin ??= event.origin;
            const connect = FrameConnect.safeParse(event.data);

            // refuse a message from another origin
            if (event.origin !== origin) {
                failed(
                    new TypeError(
                        `frame connect is invalid: '${event.origin}' is not the app's origin`,
                    ),
                );
            }
            // fail on a page that could not load its app
            else if (failure.success) {
                failed(
                    ViewError.of(
                        "VIEW_UNAVAILABLE",
                        `view '${element.title}' is unavailable: the browser could not fetch its modules`,
                    ),
                );
            }
            // refuse a connect in another shape or format
            else if (!connect.success) {
                const detail = connect.error.issues.map((issue) => issue.message).join(", ");
                failed(new TypeError(`frame connect is invalid: ${detail}`));
            }
            // close the app's last channel, as a reloaded app opens a new one
            else {
                closing?.abort();
                closing = new AbortController();
                const stopped = AbortSignal.any([signal, closing.signal]);
                opened(new FrameChannel(present(port, "a connect's port"), handlers, stopped));
            }
        };
        window.addEventListener("message", listener, { signal });
    }

    /** Call a method of the other side that it does not answer. */
    notify<Name extends FrameMethodFrom<Side>>(
        method: Name,
        parameters: FrameParameters<Name>,
    ): void {
        // refuse a request, whose answer would go unread
        const { parameters: shape, result } = FRAME_METHODS[method];
        if (result !== undefined) {
            throw new TypeError(`method '${method}' is invalid: it answers, so request it`);
        }
        this.#port.postMessage({ method, parameters: shape.parse(parameters) });
    }

    /** Call a method of the other side and wait for its answer. */
    request<Name extends FrameMethodFrom<Side>>(
        method: Name,
        parameters: FrameParameters<Name>,
    ): Promise<FrameResult<Name>> {
        // refuse a notification, which gets no answer to wait for
        const { parameters: shape, result } = FRAME_METHODS[method];
        if (result === undefined) {
            throw new TypeError(`method '${method}' is invalid: it does not answer, so notify it`);
        }

        // send the request under a new number, and wait for its answer
        const id = this.#next++;
        const answer = new Promise<FrameResult<Name>>((resolve, reject) => {
            this.#waiting.set(id, {
                method,
                // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the method's own schema parses its answer
                resolve: (value) => resolve(result.parse(value) as FrameResult<Name>),
                reject,
            });
        });
        this.#port.postMessage({ id, method, parameters: shape.parse(parameters) });

        return answer;
    }

    /** Handle a message of the other side: a request, a notification, or an answer. */
    async #receive(data: unknown): Promise<void> {
        const message = FrameMessage.parse(data);

        // settle a request with its failure
        if ("error" in message) {
            this.#settle(message.id).reject(new Error(message.error.message));
        }
        // settle a request with its answer
        else if ("result" in message) {
            this.#settle(message.id).resolve(message.result);
        }
        // answer a request, failure included
        else if ("id" in message) {
            try {
                const result = await this.#handle(message.method, message.parameters);
                this.#port.postMessage({ id: message.id, result });
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                this.#port.postMessage({ id: message.id, error: { message: reason } });
            }
        }
        // run a notification
        else {
            await this.#handle(message.method, message.parameters);
        }
    }

    /** Run the handler of a method the other side calls, refusing any other method. */
    async #handle(method: string, parameters: unknown): Promise<unknown> {
        // refuse a method the other side does not call
        const handler = Object.hasOwn(this.#handlers, method) ? this.#handlers[method] : undefined;
        if (!FrameMethod.is(method) || handler === undefined) {
            throw new TypeError(`method '${method}' is invalid: this side does not handle it`);
        }
        const definition = FRAME_METHODS[method];

        return (await handler(definition.parameters.parse(parameters))) ?? null;
    }

    /** Take the waiting request a message answers, refusing an answer to none. */
    #settle(id: number): Waiting {
        // refuse an answer to no request
        const waiting = this.#waiting.get(id);
        if (waiting === undefined) {
            throw new TypeError(`answer '${id}' is invalid: no request waits for it`);
        }
        this.#waiting.delete(id);

        return waiting;
    }
}
