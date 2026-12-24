import { Answer } from "@destack/object";
import type { RunFunction } from "@destack/object/workload";
import { type JsonValue, schema } from "@destack/schema";
import { MachineError } from "../error/index.ts";

/** The most calls of one run: two for each of the 500 entries of a page. */
const MAX_CALLS = 1000;

/** The calls running at once: the connections one Cloudflare Worker waits for at once. */
const MAX_RUNNING = 6;

/** The most bytes one run and its host exchange: eight public files of 8 MiB. */
const MAX_BYTES = 64 * 1024 * 1024;

/** A call as a run's process or isolate writes it. */
const RunCall = schema.object({
    /** The function's name. */
    name: schema.string().min(1),
    /** The input. */
    input: schema.jsonObject(),
});

/** One run of an export: its calls of functions, within its limits and until it ends. */
export class RuntimeRun {
    /** The random identifier its calls present. */
    readonly id: string;
    /** The name of the export it runs. */
    readonly name: string;
    /** The functions it may call, by name. */
    readonly #functions: Readonly<Record<string, RunFunction>>;
    /** Aborts once it ends, or exceeds a limit. */
    readonly #end = new AbortController();
    /** The calls that have not settled. */
    readonly #open = new Set<Promise<Answer>>();
    /** The calls waiting for one of the running ones to settle. */
    readonly #waiting: (() => void)[] = [];
    /** The calls running now. */
    #running = 0;
    /** The calls so far. */
    #count = 0;
    /** The bytes exchanged so far. */
    #bytes = 0;

    /** Begin a run of an export that may call some functions. */
    constructor(id: string, name: string, functions: Readonly<Record<string, RunFunction>>) {
        this.id = id;
        this.name = name;
        this.#functions = functions;
    }

    /** The signal that aborts once it ends, with the failure of one that exceeds a limit. */
    get signal(): AbortSignal {
        return this.#end.signal;
    }

    /** Run a call as the run wrote it, ending a run of too many. */
    async call(call: unknown): Promise<Answer> {
        const calling = Answer.of(() => this.#call(call));
        this.#open.add(calling);
        try {
            return await calling;
        } finally {
            this.#open.delete(calling);
        }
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
    async *read(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
        const decoder = new TextDecoder();
        for await (const bytes of stream) {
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

    /** Run a call once it is its turn. */
    async #call(call: unknown): Promise<JsonValue> {
        // refuse a function the run does not have
        const { name, input } = RunCall.parse(call);
        const called = Object.hasOwn(this.#functions, name) ? this.#functions[name] : undefined;
        this.signal.throwIfAborted();
        if (called === undefined) {
            throw MachineError.of(
                "CALL_DENIED",
                `call is forbidden: the run has no function '${name}'`,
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
        try {
            return await called(input, this.signal);
        } finally {
            this.#running -= 1;
            this.#waiting.shift()?.();
        }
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
