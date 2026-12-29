import { type Environment, HttpTransport } from "@destack/environment";
import { VERSION_PARAMETER } from "@destack/package/file";
import { Digest } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { CallError, ObjectError } from "../error/index.ts";
import { ObjectFileInput, ObjectFile, PART_BYTES, ObjectFilePart } from "./file.ts";

/** How many parts of a file are sent at once, as browsers open six connections to a host. */
const CONCURRENT_PARTS = 4;

/** How often a part is sent before its file fails. */
const PART_ATTEMPTS = 4;

/** The media type of a file whose own the sender does not know (RFC 2046 4.5.1). */
const UNKNOWN_TYPE = "application/octet-stream";

/** How long a part waits before it is sent again, doubled each time. */
const RETRY_MILLISECONDS = 500;

/** The statuses a server answers while it may take a part later. */
const RETRIED: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Where a store is mounted, and how requests to it are sent. */
export interface Endpoint {
    /** The URL the store is mounted at, whose query each request repeats. */
    readonly url: string;
    /** Send a request, with the caller's credential. */
    readonly fetch: (request: Request) => Promise<Response>;
}

/** The server a client sends files to, and the effects it sends them with. */
export interface ObjectFileClientOptions extends Endpoint {
    /** The clock of retries, the crypto of hashes, and the scheduler counting the work. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "scheduler">;
    /** The files of the device, absent for a client that stores none. */
    readonly cache?: {
        /** Store a file at an address. */
        readonly put: (address: URL, response: Response) => Promise<void>;
    };
}

/** The bytes of a file to send, as a Blob has them. */
export interface UploadSource {
    /** How many there are. */
    readonly size: number;
    /** Take the bytes from a start to an end. */
    readonly slice: (
        start: number,
        end: number,
    ) => { readonly bytes: () => Promise<Uint8Array<ArrayBuffer>> };
}

/** What a file on its way is called and what it is. */
export type UploadInput = Omit<ObjectFileInput, "parts">;

/** How far a file on its way is. */
export type UploadStatus = "sending" | "paused" | "done" | "failed" | "cancelled";

/** Why a file could not be sent: the connection was lost, or the server refused it. */
export type UploadReason = "connection" | "refusal";

/** A client's files: it sends them in parts, and writes the addresses of objects' files. */
export class ObjectFileClient {
    /** The server and effects. */
    readonly #options: ObjectFileClientOptions;

    /** Send files to a server. */
    constructor(options: ObjectFileClientOptions) {
        this.#options = options;
    }

    /** Start sending a file without the parts sent before, its empty media type as unknown. */
    upload(body: UploadSource, input: UploadInput, sent: readonly ObjectFilePart[] = []): Upload {
        return new PartUpload(body, input, this.#options, sent);
    }

    /** Open an object's file. */
    async open(
        object: ObjectReference,
        field: string,
    ): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
        // ask for it as the caller, throwing the server's refusal
        const address = ObjectFile.address(this.#options.url, object, field);
        const answer = await this.#options.fetch(new Request(address));
        if (!answer.ok || answer.body === null) {
            throw await PartUpload.failure(answer);
        }

        return answer.body;
    }
}

/** A file on its way to a store: how much of it arrived, and how to pause or stop it. */
export interface Upload {
    /** The file's name and media type. */
    readonly input: UploadInput;
    /** The file's size in bytes. */
    readonly size: number;
    /** The file, once the store has it. */
    readonly done: Promise<ObjectFile>;
    /** Whether it is sent, paused, done, failed or cancelled. */
    readonly status: UploadStatus;
    /** Why it failed, absent for one that did not. */
    readonly reason: UploadReason | undefined;
    /** The error it failed with, absent for one that did not. */
    readonly error: Error | undefined;
    /** The parts that arrived, which a later upload of the file does not send again. */
    readonly parts: readonly ObjectFilePart[];
    /** How many of its bytes arrived. */
    readonly loaded: number;
    /** Send no further part until it is resumed. */
    readonly pause: () => void;
    /** Go on sending. */
    readonly resume: () => void;
    /** Stop sending for good, which fails `done`. */
    readonly cancel: () => void;
    /** Run a listener at each change, until it stops. */
    readonly watch: (listener: () => void) => () => void;
}

/** A file on its way: its parts are sent by several at once, each again until it arrives. */
class PartUpload implements Upload {
    /** The file's name and media type. */
    readonly input: UploadInput;
    /** The file's size in bytes. */
    readonly size: number;
    /** The file, once the server has it. */
    readonly done: Promise<ObjectFile>;
    /** The bytes to send. */
    readonly #body: UploadSource;
    /** The server and effects. */
    readonly #options: ObjectFileClientOptions;
    /** The parts that arrived, by place. */
    readonly #parts: (ObjectFilePart | undefined)[];
    /** The parts sent before, by digest. */
    readonly #sent: ReadonlyMap<Digest, ObjectFilePart>;
    /** The places of the parts still to send. */
    readonly #waiting: number[];
    /** Aborts the requests once the upload is cancelled. */
    readonly #cancelling = new AbortController();
    /** Runs at each change. */
    readonly #listeners = new Set<() => void>();
    /** Resolves as a paused upload goes on. */
    #resumed: PromiseWithResolvers<void> | undefined;
    /** How far it is. */
    #status: UploadStatus = "sending";
    /** Whether the last request got no answer. */
    #isLost = false;
    /** Why it failed, absent for one that did not. */
    #error: Error | undefined;

    /** Start sending a file. */
    constructor(
        body: UploadSource,
        input: UploadInput,
        options: ObjectFileClientOptions,
        sent: readonly ObjectFilePart[],
    ) {
        // cut it into parts, none for an empty file
        const count = Math.ceil(body.size / PART_BYTES);
        this.#body = body;
        this.#options = options;
        this.#sent = new Map(sent.map((part) => [part.digest, part]));
        this.#parts = Array.from({ length: count }, () => undefined);
        this.#waiting = Array.from({ length: count }, (_, place) => place);
        this.input = { ...input, type: input.type === "" ? UNKNOWN_TYPE : input.type };
        this.size = body.size;

        // send it, telling whoever watches how it ended
        this.done = this.#send();
        this.done.then(
            () => this.#become("done"),
            (error: unknown) => {
                this.#error = error instanceof Error ? error : new Error(String(error));
                this.#become(this.#cancelling.signal.aborted ? "cancelled" : "failed");
            },
        );
    }

    /** How far it is. */
    get status(): UploadStatus {
        return this.#status;
    }

    /** Why it failed, absent for one that did not. */
    get reason(): UploadReason | undefined {
        return this.#status === "failed" ? (this.#isLost ? "connection" : "refusal") : undefined;
    }

    /** The error it failed with, absent for one that did not. */
    get error(): Error | undefined {
        return this.#status === "failed" ? this.#error : undefined;
    }

    /** The parts that arrived. */
    get parts(): readonly ObjectFilePart[] {
        return this.#parts.filter((part) => part !== undefined);
    }

    /** The bytes that arrived. */
    get loaded(): number {
        return this.parts.reduce((total, part) => total + part.size, 0);
    }

    /** Send no further part until it is resumed. */
    pause(): void {
        if (this.#status === "sending") {
            this.#resumed = Promise.withResolvers<void>();
            this.#become("paused");
        }
    }

    /** Go on sending. */
    resume(): void {
        if (this.#status === "paused") {
            this.#resumed?.resolve();
            this.#resumed = undefined;
            this.#become("sending");
        }
    }

    /** Stop sending for good, which fails `done`. */
    cancel(): void {
        this.#cancelling.abort(new DOMException("the upload was cancelled", "AbortError"));
        this.#resumed?.resolve();
    }

    /** Run a listener at each change, until it stops. */
    watch(listener: () => void): () => void {
        this.#listeners.add(listener);

        return () => void this.#listeners.delete(listener);
    }

    /** Change how far it is, and notify the listeners. */
    #become(status: UploadStatus): void {
        this.#status = status;
        this.#notify();
    }

    /** Notify the listeners of a change. */
    #notify(): void {
        for (const listener of this.#listeners) {
            listener();
        }
    }

    /** Send every part, then make the file of them. */
    async #send(): Promise<ObjectFile> {
        // send several parts at once, the first failure stopping the rest
        const senders = Array.from({ length: CONCURRENT_PARTS }, () => this.#sendParts());
        try {
            await Promise.all(senders);
        } catch (error) {
            this.#waiting.length = 0;
            throw error;
        }

        // make the file
        const parts = [...this.parts];
        const answer = await this.#request(ObjectFileInput.address(this.#options.url), {
            method: "POST",
            body: JSON.stringify({ ...this.input, parts } satisfies ObjectFileInput),
        });

        // store it on the device, whose page shows it before the server has its object
        const file = ObjectFile.parse(answer);
        const response = new Response(this.#stream(), { headers: ObjectFile.headers(file, true) });
        const address = new URL(this.#options.url);
        address.searchParams.set(VERSION_PARAMETER, file.signature);
        await this.#options.cache?.put(address, response).catch(reportError);

        return file;
    }

    /** Read the bytes as a stream, a part at a time. */
    #stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
        let offset = 0;

        return new ReadableStream({
            pull: async (controller) => {
                // end after the last part
                if (offset >= this.size) {
                    controller.close();

                    return;
                }

                // read the next one
                const end = Math.min(offset + PART_BYTES, this.size);
                controller.enqueue(await this.#body.slice(offset, end).bytes());
                offset = end;
            },
        });
    }

    /** Send parts until none waits. */
    async #sendParts(): Promise<void> {
        for (;;) {
            // wait while it is paused, then take the next part
            await this.#resumed?.promise;
            this.#cancelling.signal.throwIfAborted();
            const place = this.#waiting.shift();
            if (place === undefined) {
                return;
            }

            // read and hash it, in flight as the page's work
            const { clock, crypto, scheduler } = this.#options.environment;
            const start = place * PART_BYTES;
            const part = this.#body.slice(start, Math.min(start + PART_BYTES, this.size));
            const { bytes, digest } = await scheduler.task(async () => {
                const read = await part.bytes();

                return { bytes: read, digest: await Digest.of(read, crypto) };
            });

            // use the part sent before, while the server stores it
            const sent = this.#sent.get(digest);
            if (sent !== undefined && sent.expiresAt > clock.now()) {
                this.#parts[place] = sent;
                this.#notify();
                continue;
            }

            // send it
            const address = ObjectFilePart.address(this.#options.url, digest);
            const answer = await this.#request(address, { method: "PUT", body: bytes });
            this.#parts[place] = ObjectFilePart.parse(answer);
            this.#notify();
        }
    }

    /** Send a request and read its answer, again while the server may take it later. */
    async #request(
        address: string,
        options: {
            readonly method: string;
            readonly body: string | Uint8Array<ArrayBuffer>;
        },
    ): Promise<unknown> {
        // send as the options say, until the upload is cancelled
        const { clock, scheduler } = this.#options.environment;
        const { signal } = this.#cancelling;

        // try it, counting the attempts the server did not ask to wait for
        for (let attempt = 1; ;) {
            // send it, taking a lost connection as a failure to retry
            const request = new Request(address, { ...options, signal });
            const answer = await this.#options.fetch(request).catch((error: unknown) => {
                signal.throwIfAborted();
                if (attempt === PART_ATTEMPTS) {
                    this.#isLost = true;
                    throw ObjectError.of(
                        "SERVER_UNAVAILABLE",
                        "server is unavailable: the file did not arrive",
                        {
                            cause: error,
                        },
                    );
                }
            });

            this.#isLost = answer === undefined;

            // read a success, in flight as the page's work
            if (answer?.ok === true) {
                return await scheduler.task(async (): Promise<unknown> => await answer.json());
            }

            // refuse what no retry changes, a server over its rate saying when one does
            const due =
                answer?.status === 429 ? HttpTransport.retryAfter(answer, clock.now()) : undefined;
            const isLast = attempt === PART_ATTEMPTS && due === undefined;
            if (answer !== undefined && (isLast || !RETRIED.has(answer.status))) {
                throw await PartUpload.failure(answer);
            }
            await answer?.body?.cancel();

            // wait as long as it asks, else longer at each attempt
            await clock.sleep(due ?? RETRY_MILLISECONDS * 2 ** (attempt - 1), signal);
            attempt += due === undefined ? 1 : 0;
        }
    }

    /** Read a refusal as the call error it is. */
    static async failure(answer: Response): Promise<Error> {
        const body: unknown = await answer.json().catch(() => undefined);

        return (
            CallError.fromJson(body) ??
            new TypeError(`upload failed: the server answered ${answer.status}`)
        );
    }
}
