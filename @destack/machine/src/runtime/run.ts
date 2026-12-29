import { Failure } from "@destack/error";
import { Answer, RequestBody } from "@destack/object";
import type { RunImport } from "@destack/object/workload";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { MachineError } from "../error/index.ts";

/** The most calls of one run: two for each of the 500 entries of a page. */
const MAX_CALLS = 1000;

/** The calls running at once: the eight public files of 8 MiB that a run may exchange. */
const MAX_RUNNING = 8;

/** The most bytes one run and its host exchange: eight public files of 8 MiB. */
const MAX_BYTES = 64 * 1024 * 1024;

/** The most bytes of one response that a run reads: a page of 2500 events of about 3 KB. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** A call as a run's process or isolate writes it. */
const RunCall = schema.object({
    /** The import's name. */
    name: schema.string().min(1),
    /** The input. */
    input: schema.jsonObject(),
});

/** One run of an export: its calls of imports, within its limits and until it ends. */
export class ExportRun {
    /** The name of the export it runs. */
    readonly name: string;
    /** The imports it may call, by name. */
    readonly #imports: Readonly<Record<string, RunImport>>;
    /** Aborts once it ends, or exceeds a limit. */
    readonly #end = new AbortController();
    /** The calls and bodies that have not settled. */
    readonly #open = new Set<Promise<unknown>>();
    /** The calls waiting for one of the running ones to settle. */
    readonly #waiting: (() => void)[] = [];
    /** The calls running now. */
    #running = 0;
    /** The calls so far. */
    #count = 0;
    /** The bytes exchanged so far. */
    #bytes = 0;

    /** Begin a run of an export that may call some imports. */
    constructor(name: string, imports: Readonly<Record<string, RunImport>>) {
        this.name = name;
        this.#imports = imports;
    }

    /** The signal that aborts once it ends, with the failure of one that exceeds a limit. */
    get signal(): AbortSignal {
        return this.#end.signal;
    }

    /** Run a call as the run wrote it, reading a response whole and ending a run of too many. */
    async call(call: unknown): Promise<Answer> {
        return await this.#settle(
            Answer.of(async () => {
                const answer = await this.#call(call);

                return answer instanceof Response ? await ExportRun.#read(answer) : answer;
            }),
        );
    }

    /** Run a call as the run wrote it, passing a response on with its body as a stream. */
    async open(call: unknown): Promise<Answer | Response> {
        let response: Response | undefined;
        const answer = await this.#settle(
            Answer.of(async () => {
                const answered = await this.#call(call);
                response = answered instanceof Response ? answered : undefined;

                return answered instanceof Response ? null : answered;
            }),
        );

        return response ?? answer;
    }

    /** End the run, refusing further calls and waiting for the running ones to settle. */
    async close(): Promise<void> {
        // abort the running calls, and refuse the waiting ones
        this.#end.abort(
            MachineError.of("CALL_DENIED", `call is forbidden: run of '${this.name}' ended`),
        );
        for (const wake of this.#waiting.splice(0)) {
            wake();
        }

        await Promise.all(this.#open);
    }

    /** Read what the run writes as text, ending one that exceeds the exchange's size. */
    async *read(chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): AsyncGenerator<string> {
        const decoder = new TextDecoder();
        for await (const bytes of chunks) {
            this.#spend(bytes.byteLength);
            yield decoder.decode(bytes, { stream: true });
        }
    }

    /** Encode a value for the run as a line, ending one that exceeds the exchange's size. */
    encode(value: unknown): Uint8Array<ArrayBuffer> {
        const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
        this.#spend(bytes.byteLength);

        return bytes;
    }

    /** Wait for work of the run, which ends after it settles. */
    async #settle<Result>(working: Promise<Result>): Promise<Result> {
        this.#open.add(working);
        try {
            return await working;
        } finally {
            this.#open.delete(working);
        }
    }

    /** Run a call once it is its turn, which lasts until its body ends. */
    async #call(call: unknown): Promise<JsonValue | Response> {
        // refuse an import the run does not have
        const { name, input } = RunCall.parse(call);
        const called = Object.hasOwn(this.#imports, name) ? this.#imports[name] : undefined;
        this.signal.throwIfAborted();
        if (called === undefined) {
            throw MachineError.of(
                "CALL_DENIED",
                `call is forbidden: the run has no import '${name}'`,
            );
        }

        // end the run with one call too many
        this.#count += 1;
        if (this.#count > MAX_CALLS) {
            throw this.#exhaust(`${MAX_CALLS} calls`);
        }

        // wait for its turn, unless the run ends first
        while (this.#running >= MAX_RUNNING && !this.signal.aborted) {
            const { promise, resolve } = Promise.withResolvers<void>();
            this.#waiting.push(resolve);
            await promise;
        }
        this.signal.throwIfAborted();

        // call it, then wake the next one
        this.#running += 1;
        let isStreaming = false;
        try {
            const answer = await called(input, this.signal);
            if (!(answer instanceof Response) || answer.body === null) {
                return answer;
            }
            isStreaming = true;

            return new Response(this.#pass(answer.body), answer);
        } finally {
            if (!isStreaming) {
                this.#release();
            }
        }
    }

    /** Read a response as a run gets it, with an empty body and `isTooLarge` over the limit. */
    static async #read(response: Response): Promise<JsonObject> {
        // read the body, whose declared length may be of its encoded form
        const text = await RequestBody.text(
            { body: response.body, headers: new Headers() },
            "the response",
            MAX_RESPONSE_BYTES,
        ).catch((error: unknown) => {
            if (Failure.of(error).reason !== "BODY_SIZE_INVALID") {
                throw error;
            }

            return undefined;
        });

        return {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: text ?? "",
            ...(text === undefined ? { isTooLarge: true } : {}),
        };
    }

    /** Let the next waiting call run. */
    #release(): void {
        this.#running -= 1;
        this.#waiting.shift()?.();
    }

    /** Pass a body on until the run ends, counting its bytes. */
    #pass(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array<ArrayBuffer>> {
        // let the next call run once the body ended, was left or failed
        const reader = body.getReader();
        const { signal } = this;
        const open = Promise.withResolvers<void>();
        this.#open.add(open.promise);
        const finish = () => {
            if (this.#open.delete(open.promise)) {
                signal.removeEventListener("abort", end);
                open.resolve();
                this.#release();
            }
        };

        // end the body with the run
        const end = () => void reader.cancel(signal.reason).then(finish, finish);
        signal.addEventListener("abort", end, { once: true });

        // pass each chunk on as bytes, the only streams that enter an isolate
        return new ReadableStream({
            type: "bytes",
            pull: async (controller) => {
                try {
                    const { done, value } = await reader.read();
                    signal.throwIfAborted();
                    if (done) {
                        controller.close();
                        controller.byobRequest?.respond(0);
                        finish();
                    } else {
                        this.#spend(value.byteLength);
                        controller.enqueue(new Uint8Array(value));
                    }
                } catch (error) {
                    finish();
                    throw error;
                }
            },
            cancel: async (reason) => {
                await reader.cancel(reason).finally(finish);
            },
        });
    }

    /** Count bytes of the exchange, ending a run that exceeds its size. */
    #spend(bytes: number): void {
        this.#bytes += bytes;
        if (this.#bytes > MAX_BYTES) {
            throw this.#exhaust(`${MAX_BYTES} bytes`);
        }
    }

    /** End the run by the limit it exceeds, returning the failure. */
    #exhaust(limit: string): Error {
        const error = MachineError.of("RUN_EXHAUSTED", `run of '${this.name}' exceeds ${limit}`);
        this.#end.abort(error);

        return error;
    }
}
