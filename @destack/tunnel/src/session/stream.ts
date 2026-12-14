import { TunnelError } from "../error/index.ts";
import { Pipe } from "@destack/environment";
import { Frame, FrameFlag, FrameType, MAX_PAYLOAD_BYTES } from "./frame.ts";
import { Head, type RequestHead, type ResponseHead } from "./head.ts";
import type { Session } from "./session.ts";

/** The bytes a stream sends before its receiver first credits them: 256 KiB. */
export const WINDOW_BYTES = 256 * 1024;

/** The widest a receiver grows a stream's window: 16 MiB, about 320 MB/s at 50 ms. */
export const MAX_WINDOW_BYTES = 16 * 1024 * 1024;

/** One HTTP exchange of a session: the request's bytes one way and the response's back. */
export class Stream {
    /** The stream's identifier within its session. */
    readonly id: number;
    /** The head of the request the stream forwards. */
    readonly head: RequestHead;
    /** The bytes the peer sends. */
    readonly readable: ReadableStream<Uint8Array>;
    /** The bytes this side sends, a close sending FIN and an abort RST. */
    readonly writable: WritableStream<Uint8Array>;
    /** The head of the response the peer answers with, for a stream this side opened. */
    readonly answer: Promise<ResponseHead>;
    /** Aborts once the stream ends early, such as when the peer resets it. */
    readonly signal: AbortSignal;
    /** The session carrying the stream. */
    readonly #session: Session;
    /** The readable's controller. */
    #controller!: ReadableStreamDefaultController<Uint8Array>;
    /** Settles the answer. */
    readonly #answered = Promise.withResolvers<ResponseHead>();
    /** The bytes the peer lets this side send before crediting more. */
    #sendWindow = WINDOW_BYTES;
    /** The bytes this side lets the peer send before crediting more. */
    #window = WINDOW_BYTES;
    /** The bytes this side may still receive before crediting more. */
    #receiveWindow = WINDOW_BYTES;
    /** The bytes received that this side has not credited yet. */
    #owed = 0;
    /** The bytes received that readers have not returned to the session's window yet. */
    #unreleased = 0;
    /** The received chunks, oldest first, the first `#taken` of them already handed to readers. */
    readonly #pending: Uint8Array[] = [];
    /** How many chunks at the front of `#pending` readers took. */
    #taken = 0;
    /** The bytes of the received chunks no reader took yet. */
    #pendingBytes = 0;
    /** Wakes the read waiting for bytes, if any. */
    #arrived: PromiseWithResolvers<void> | undefined;
    /** The bytes received since the running window probe began. */
    #sample = 0;
    /** Whether a window probe waits for its ping's answer. */
    #isProbing = false;
    /** Whether the last probe's round trip carried most of the window, growing the next credit. */
    #isFilled = false;
    /** Wakes the write waiting for window, if any. */
    #credited: PromiseWithResolvers<void> | undefined;
    /** Whether this side sent FIN. */
    #isFinishSent = false;
    /** Whether the peer sent FIN. */
    #isFinishReceived = false;
    /** Aborts the stream's signal once it ends early. */
    readonly #ended = new AbortController();
    /** Why the stream ended early, once it did. */
    #failure: Error | undefined;
    /** Why this side stopped sending on the peer's reset after its FIN, once it did. */
    #sendFailure: Error | undefined;

    /** Create a stream of a session. */
    constructor(session: Session, id: number, head: RequestHead) {
        // set the stream's identity
        this.id = id;
        this.head = head;
        this.#session = session;
        this.answer = this.#answered.promise;
        this.answer.catch(() => {});
        this.signal = this.#ended.signal;

        // credit the peer as readers take bytes, and reset the stream once they cancel
        this.readable = new ReadableStream<Uint8Array>(
            {
                start: (controller) => {
                    this.#controller = controller;
                },
                pull: () => this.#deliver(),
                cancel: () => this.reset(new Error(`stream '${this.id}' was cancelled`)),
            },
            new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
        );

        // send within the window, FIN on close and RST on abort
        this.writable = new WritableStream<Uint8Array>({
            write: (chunk) => this.#send(chunk),
            close: () => this.#finish(),
            abort: (reason: unknown) =>
                this.reset(reason instanceof Error ? reason : new Error(String(reason))),
        });
    }

    /** Take a frame the peer sent for this stream. */
    receive(frame: Frame): void {
        // abort on the peer's reset, keeping an answer the peer already finished, as RFC 9113 8.1 does
        if (frame.has(FrameFlag.rst)) {
            const error = TunnelError.of(
                "STREAM_UNAVAILABLE",
                `stream '${this.id}' is unavailable: reset by the peer`,
            );
            if (this.#isFinishReceived) {
                this.#stopSending(error);
            } else {
                this.destroy(error);
            }

            return;
        }

        // take the answer's head
        if (frame.type === FrameType.data && frame.has(FrameFlag.ack)) {
            const head = Head.decodeResponse(frame.payload);
            if (head === undefined) {
                this.reset(new Error(`stream '${this.id}' was answered with no response head`));

                return;
            }
            this.#answered.resolve(head);
        }
        // take bytes within the window
        else if (frame.type === FrameType.data && frame.payload.length > 0) {
            if (frame.payload.length > this.#receiveWindow) {
                throw TunnelError.of(
                    "PROTOCOL_VIOLATION_INVALID",
                    `stream '${this.id}' is invalid: received data beyond its window`,
                );
            }
            this.#session.take(frame.payload.length);
            this.#receiveWindow -= frame.payload.length;
            this.#owed += frame.payload.length;
            this.#unreleased += frame.payload.length;
            this.#sample += frame.payload.length;
            this.#pending.push(frame.payload);
            this.#pendingBytes += frame.payload.length;
            this.#arrived?.resolve();
            this.#arrived = undefined;
            this.#probe();
        }
        // take more window and wake the write waiting for it
        else if (frame.type === FrameType.window) {
            this.#sendWindow += frame.value;
            this.#credited?.resolve();
            this.#credited = undefined;
        }

        // end the readable on the peer's FIN once readers took every byte
        if (frame.has(FrameFlag.fin)) {
            this.#isFinishReceived = true;
            this.#arrived?.resolve();
            this.#arrived = undefined;
            this.#settle();
        }
    }

    /** Send the response to the peer's request, the head before the body. */
    async respond(response: Response): Promise<void> {
        // send the head
        const head = Head.response(response);
        this.#session.send(new Frame(FrameType.data, FrameFlag.ack, this.id, 0, Head.encode(head)));

        // send the body, or end at once without one, leaving a stream the peer ended meanwhile
        try {
            if (response.body === null || !Head.hasResponseBody(head)) {
                await this.writable.close();
            } else {
                await Pipe.to(response.body, this.writable);
            }
        } catch (error) {
            if (!this.signal.aborted) {
                throw error;
            }
        }
    }

    /** Read the peer's request, with the readable of the stream as the body. */
    request(): Request {
        const hasBody = Head.hasRequestBody(this.head);

        return new Request(this.head.url, {
            method: this.head.method,
            headers: Head.headers(this.head),
            ...(hasBody ? { body: this.readable, duplex: "half" } : {}),
            signal: this.signal,
        });
    }

    /** End the stream early: tell the peer, unless it already ended, and fail both halves. */
    reset(error: Error): void {
        // tell the peer about an early end
        const isEnded = this.#isFinishSent && this.#isFinishReceived;
        if (this.#failure === undefined && !isEnded && !this.#session.isClosed) {
            this.#session.send(new Frame(FrameType.window, FrameFlag.rst, this.id));
        }

        this.destroy(error);
    }

    /** Fail both halves and the answer, and let the session forget the stream. */
    destroy(error: Error): void {
        // fail once
        if (this.#failure !== undefined) {
            return;
        }
        this.#failure = error;

        // fail the readable
        try {
            this.#controller.error(error);
        } catch {
            // the readable already closed or errored
        }

        // fail the waiting write and read
        this.#credited?.reject(error);
        this.#credited = undefined;
        this.#arrived?.reject(error);
        this.#arrived = undefined;

        // fail the answer and the request
        this.#answered.reject(error);
        this.#ended.abort(error);

        // return the bytes no reader will take to the session's window, and let the session forget the stream
        this.#session.release(this.#unreleased);
        this.#unreleased = 0;
        this.#session.forget(this.id);
    }

    /** The bytes this side lets the peer send before crediting more. */
    get window(): number {
        return this.#window;
    }

    /** Hand a reader the oldest received chunk once one arrives, crediting what it took. */
    async #deliver(): Promise<void> {
        // wait for a chunk or the peer's FIN
        while (this.#pending.length === this.#taken && !this.#isFinishReceived) {
            this.#arrived = Promise.withResolvers<void>();
            await this.#arrived.promise;
        }

        // take the oldest chunk, dropping the taken ones once they are half the queue
        const chunk = this.#pending[this.#taken];
        this.#taken += chunk === undefined ? 0 : 1;
        if (this.#taken * 2 >= this.#pending.length) {
            this.#pending.splice(0, this.#taken);
            this.#taken = 0;
        }

        // hand it over and credit the bytes taken
        if (chunk !== undefined) {
            this.#pendingBytes -= chunk.length;
            this.#controller.enqueue(chunk);
            this.#credit();
        }
        // close once every byte was taken
        else {
            this.#controller.close();
        }
    }

    /** Send bytes as the window allows, waiting for credit as it runs out. */
    async #send(chunk: Uint8Array): Promise<void> {
        let bytes = chunk;
        while (bytes.length > 0) {
            // refuse writes to an ended stream, or to one the peer stopped reading
            const failure = this.#failure ?? this.#sendFailure;
            if (failure !== undefined) {
                throw failure;
            }

            // wait for credit once the stream's window ran out
            if (this.#sendWindow === 0) {
                this.#credited = Promise.withResolvers<void>();
                await this.#credited.promise;
            }
            // wait for credit once the session's window ran out
            else if (this.#session.sendWindow <= 0) {
                await this.#session.credited();
            }
            // send a frame within both windows
            else {
                const length = Math.min(
                    bytes.length,
                    this.#sendWindow,
                    this.#session.sendWindow,
                    MAX_PAYLOAD_BYTES,
                );
                this.#session.send(
                    new Frame(FrameType.data, 0, this.id, 0, bytes.subarray(0, length)),
                );
                this.#sendWindow -= length;
                this.#session.spend(length);
                bytes = bytes.subarray(length);
            }
        }
    }

    /** Send FIN once every written byte left. */
    #finish(): void {
        // send nothing on a stream the peer reset, closed as RFC 9113 5.1 has it
        if (this.#sendFailure !== undefined) {
            return;
        }
        this.#isFinishSent = true;
        this.#session.send(new Frame(FrameType.data, FrameFlag.fin, this.id));
        this.#settle();
    }

    /** Stop sending on the peer's reset after its FIN, keeping its answer for readers. */
    #stopSending(error: Error): void {
        // refuse further writes, fail the one waiting for credit, and tell the work sending that its peer stopped
        this.#sendFailure = error;
        this.#isFinishSent = true;
        this.#credited?.reject(error);
        this.#credited = undefined;
        this.#ended.abort(error);

        // forget the stream once both sides ended
        this.#settle();
    }

    /** Let the session forget the stream once both halves ended. */
    #settle(): void {
        if (this.#isFinishSent && this.#isFinishReceived) {
            this.#session.forget(this.id);
        }
    }

    /** Return the bytes readers took to the session's window. */
    #credit(): void {
        // return what readers took to the session's window
        const read = this.#unreleased - this.#pendingBytes;
        if (read > 0) {
            this.#session.release(read);
            this.#unreleased -= read;
        }

        // wait for half the window taken by readers
        const taken = this.#owed - this.#pendingBytes;
        if (taken < this.#window / 2 || this.#failure !== undefined) {
            return;
        }

        // grow the window with the credit once a round trip filled it and readers took half of it
        const growth = this.#isFilled ? Math.min(this.#window, MAX_WINDOW_BYTES - this.#window) : 0;
        this.#isFilled = false;
        this.#window += growth;

        // credit the bytes taken and the growth to the stream and the session
        this.#session.send(new Frame(FrameType.window, 0, this.id, taken + growth));
        this.#receiveWindow += taken + growth;
        this.#owed -= taken;
    }

    /** Count the bytes arriving within one ping's round trip. */
    #probe(): void {
        // run one probe at a time, below the widest window
        if (this.#isProbing || this.#window >= MAX_WINDOW_BYTES) {
            return;
        }

        // count from the ping and measure after the answer
        this.#isProbing = true;
        this.#sample = 0;
        this.#session.ping().then(
            () => this.#measure(),
            // end the probe of a session that ended before answering
            () => (this.#isProbing = false),
        );
    }

    /** End a probe, noting whether its round trip carried two thirds of the window. */
    #measure(): void {
        this.#isProbing = false;
        this.#isFilled = this.#failure === undefined && this.#sample >= (this.#window * 2) / 3;
    }
}
