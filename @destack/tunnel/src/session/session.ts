import { TunnelError } from "../error/index.ts";
import { Pipe } from "@destack/environment";
import { Frame, FrameFlag, FrameType, GoAwayCode } from "./frame.ts";
import { Head, type RequestHead } from "./head.ts";
import { Stream } from "./stream.ts";

/** The most streams a session has open each way: 1,000, ten times RFC 9113's floor of 100. */
export const MAX_STREAMS = 1000;

/** The bytes a peer may send across a session's streams before credit: a stream's widest window. */
export const SESSION_WINDOW_BYTES = 16 * 1024 * 1024;

/** The WebSocket, or any other message channel, a session sends its frames over. */
export interface Transport {
    /** Send one frame as one binary message. */
    readonly send: (message: Uint8Array<ArrayBuffer>) => void;
    /** Close the channel. */
    readonly close: () => void;
}

/** Which end of the channel a session is: the dialing side opens odd streams. */
export type SessionRole = "client" | "server";

/** What a session does with its peer's streams. */
export interface SessionOptions {
    /** Take a stream the peer opened. */
    readonly accept: (stream: Stream) => void;
}

/** Streams multiplexed over one message channel, as yamux multiplexes them over one connection. */
export class Session {
    /** The channel carrying the frames. */
    readonly #transport: Transport;
    /** What to do with the peer's streams and pings. */
    readonly #options: SessionOptions;
    /** The open streams, by identifier. */
    readonly #streams = new Map<number, Stream>();
    /** The identifier of the next stream this side opens. */
    #next: number;
    /** The pings waiting for their answer, by value. */
    readonly #pings = new Map<number, PromiseWithResolvers<void>>();
    /** The value of the next ping. */
    #ping = 0;
    /** Whether the session ended. */
    #isClosed = false;
    /** The bytes the peer lets this side send across all streams before crediting more. */
    #sendWindow = SESSION_WINDOW_BYTES;
    /** The bytes this side may still receive across all streams before crediting more. */
    #receiveWindow = SESSION_WINDOW_BYTES;
    /** The bytes readers took or streams dropped that this side has not credited the peer yet. */
    #owed = 0;
    /** The writes waiting for the session's window. */
    readonly #waiting = new Set<PromiseWithResolvers<void>>();

    /** Open a session over a transport, as the side that dialed or accepted the transport. */
    constructor(transport: Transport, role: SessionRole, options: SessionOptions) {
        this.#transport = transport;
        this.#options = options;
        this.#next = role === "client" ? 1 : 2;
    }

    /** Whether the session ended. */
    get isClosed(): boolean {
        return this.#isClosed;
    }

    /** How many streams are open. */
    get size(): number {
        return this.#streams.size;
    }

    /** Open a stream with the head of a request. */
    open(head: RequestHead): Stream {
        // refuse streams on an ended session
        if (this.#isClosed) {
            throw TunnelError.of("SESSION_UNAVAILABLE", "session is unavailable: closed");
        }

        // announce the stream with the request's head
        const stream = new Stream(this, this.#next, head);
        this.#next += 2;
        this.#streams.set(stream.id, stream);
        this.send(new Frame(FrameType.data, FrameFlag.syn, stream.id, 0, Head.encode(head)));

        return stream;
    }

    /** Forward a request to the peer over a new stream, and return the peer's response. */
    async fetch(request: Request): Promise<Response> {
        // open the stream, resetting it once the request aborts
        const stream = this.open(Head.request(request));
        const abort = () => stream.reset(new Error("the request was aborted"));
        request.signal.addEventListener("abort", abort, { once: true });

        // send the body, resetting the stream on a failed read
        const sending =
            request.body === null
                ? stream.writable.close()
                : Pipe.to(request.body, stream.writable);
        sending.catch((error: unknown) =>
            stream.reset(error instanceof Error ? error : new Error(String(error))),
        );

        // answer with the peer's head and the stream's bytes
        const head = await stream.answer;
        const body = Head.hasResponseBody(head) ? stream.readable : null;

        return new Response(body, { status: head.status, headers: Head.headers(head) });
    }

    /** Probe the peer, and resolve on the peer's reply (or reject when the session ends first). */
    ping(): Promise<void> {
        // refuse pings on an ended session
        if (this.#isClosed) {
            return Promise.reject(
                TunnelError.of("SESSION_UNAVAILABLE", "session is unavailable: closed"),
            );
        }

        // send a value the answer names
        const answer = Promise.withResolvers<void>();
        const value = this.#ping++ >>> 0;
        this.#pings.set(value, answer);
        this.send(new Frame(FrameType.ping, FrameFlag.syn, 0, value));

        return answer.promise;
    }

    /** Take one message from the transport, and end the session on a broken frame. */
    receive(message: Uint8Array): void {
        // dispatch the frame, ending the session on a protocol violation
        let accepted: Stream | undefined;
        try {
            accepted = this.#receive(Frame.decode(message));
        } catch (error) {
            if (!TunnelError.is(error, "PROTOCOL_VIOLATION_INVALID")) {
                throw error;
            }
            this.close(GoAwayCode.protocol);
        }

        // hand a stream the peer opened over, outside the protocol's failures
        if (accepted !== undefined) {
            this.#options.accept(accepted);
        }
    }

    /** Send a frame, unless the session ended. */
    send(frame: Frame): void {
        if (!this.#isClosed) {
            this.#transport.send(frame.encode());
        }
    }

    /** Forget a destroyed stream. */
    forget(id: number): void {
        this.#streams.delete(id);
    }

    /** The bytes this side may still send across all streams. */
    get sendWindow(): number {
        return this.#sendWindow;
    }

    /** Wait until the peer credits the session's window. */
    async credited(): Promise<void> {
        // fail at once on an ended session
        if (this.#isClosed) {
            throw TunnelError.of("SESSION_UNAVAILABLE", "session is unavailable: closed");
        }

        // wait for the peer's next credit
        const waiting = Promise.withResolvers<void>();
        this.#waiting.add(waiting);
        await waiting.promise;
    }

    /** Count bytes a stream sends against the session's window. */
    spend(bytes: number): void {
        this.#sendWindow -= bytes;
    }

    /** Count bytes a stream received against the session's window. */
    take(bytes: number): void {
        if (bytes > this.#receiveWindow) {
            throw TunnelError.of(
                "PROTOCOL_VIOLATION_INVALID",
                "session is invalid: received data beyond its window",
            );
        }
        this.#receiveWindow -= bytes;
    }

    /** Return bytes readers took or a stream dropped. */
    release(bytes: number): void {
        this.#owed += bytes;
        if (this.#owed >= SESSION_WINDOW_BYTES / 2) {
            this.send(new Frame(FrameType.window, 0, 0, this.#owed));
            this.#receiveWindow += this.#owed;
            this.#owed = 0;
        }
    }

    /** End the session: send `goAway` to the peer, destroy every stream and close the transport. */
    close(code: GoAwayCode = GoAwayCode.normal): void {
        this.send(new Frame(FrameType.goAway, 0, 0, code));
        this.terminate(code);
        this.#transport.close();
    }

    /** Destroy every stream by a go-away's code, undefined for a lost transport. */
    terminate(code: GoAwayCode | undefined): void {
        // retry at once after a normal go-away, as its peer ended on purpose
        const closed = () =>
            TunnelError.of(
                "SESSION_UNAVAILABLE",
                "session is unavailable: closed",
                code === GoAwayCode.normal ? { retryAfter: 0 } : {},
            );

        // refuse further frames, fail unanswered pings, and end every stream
        this.#isClosed = true;
        for (const answer of this.#pings.values()) {
            answer.reject(closed());
        }
        this.#pings.clear();
        for (const waiting of this.#waiting) {
            waiting.reject(closed());
        }
        this.#waiting.clear();
        for (const stream of this.#streams.values()) {
            stream.destroy(closed());
        }
        this.#streams.clear();
    }

    /** Dispatch a frame to the session or its stream, returning a stream the peer opened. */
    #receive(frame: Frame): Stream | undefined {
        // answer a ping
        if (frame.type === FrameType.ping && !frame.has(FrameFlag.ack)) {
            this.send(new Frame(FrameType.ping, FrameFlag.ack, 0, frame.value));
        }
        // resolve an answered ping
        else if (frame.type === FrameType.ping) {
            this.#pings.get(frame.value)?.resolve();
            this.#pings.delete(frame.value);
        }
        // take more of the session's window and wake the writes waiting for it
        else if (frame.type === FrameType.window && frame.stream === 0) {
            this.#sendWindow += frame.value;
            for (const waiting of this.#waiting) {
                waiting.resolve();
            }
            this.#waiting.clear();
        }
        // end on the peer's go-away, reading a code it does not know as a broken protocol
        else if (frame.type === FrameType.goAway) {
            const code =
                frame.value === GoAwayCode.normal ? GoAwayCode.normal : GoAwayCode.protocol;
            this.terminate(code);
            this.#transport.close();
        }
        // open a stream the peer opens
        else if (frame.has(FrameFlag.syn)) {
            return this.#open(frame);
        }
        // hand stream frames to their stream, dropping late frames of streams already gone
        else {
            this.#streams.get(frame.stream)?.receive(frame);
        }

        return undefined;
    }

    /** Accept a stream the peer opened with a SYN. */
    #open(frame: Frame): Stream | undefined {
        // refuse identifiers the peer may not open
        const isOwn = frame.stream % 2 === this.#next % 2;
        if (frame.stream === 0 || isOwn || this.#streams.has(frame.stream)) {
            throw TunnelError.of(
                "PROTOCOL_VIOLATION_INVALID",
                `peer stream '${frame.stream}' is invalid: opened by the wrong side`,
            );
        }
        // reset a stream beyond the open streams a session allows
        else if (this.#streams.size >= MAX_STREAMS) {
            this.send(new Frame(FrameType.window, FrameFlag.rst, frame.stream));

            return undefined;
        }

        // add the stream under its request head
        const head = Head.decodeRequest(frame.payload);
        if (head === undefined) {
            throw TunnelError.of(
                "PROTOCOL_VIOLATION_INVALID",
                `peer stream '${frame.stream}' is invalid: opened without a request head`,
            );
        }
        const stream = new Stream(this, frame.stream, head);
        this.#streams.set(stream.id, stream);

        return stream;
    }
}
