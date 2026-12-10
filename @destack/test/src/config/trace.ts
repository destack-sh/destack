import { dirname, join } from "node:path";
import type { FileSystem } from "@destack/environment";
import type { SimulatedTelemetry, Simulation } from "@destack/environment/simulation";
import { OtlpExport } from "@destack/telemetry/otlp";
import type { JsonValue } from "@destack/schema";

/** The directory below a package its tests' traces are written to. */
const TRACE_DIRECTORY = ".destack/test/trace";

/** The kind of a trace's file: a world's spans and logs, or a store's objects. */
export type TraceKind = "otlp.jsonl" | "objects.json";

/** The files a failed, hung or traced test's worlds and stores leave below its package. */
export class Trace {
    /** The package's directory. */
    readonly directory: string;
    /** The test's name. */
    readonly test: string;

    /** Create the trace of a test below its package's directory. */
    constructor(directory: string, test: string) {
        this.directory = directory;
        this.test = test;
    }

    /** Read the path of the file of a kind for a world or store by its place, "*" for each. */
    path(index: number | "*", kind: TraceKind): string {
        const test = this.test.toLowerCase().replaceAll(/[^a-z0-9.]+/gu, "-");

        return join(this.directory, TRACE_DIRECTORY, `${test}-${String(index)}.${kind}`);
    }

    /** Write a world's host spans and logs as OTLP/JSON lines, answering the file. */
    async write(index: number, telemetry: SimulatedTelemetry, files: FileSystem): Promise<string> {
        const exports = [OtlpExport.traces(telemetry.hostSpans), OtlpExport.logs(telemetry.logs)];
        const text = exports.map((each) => `${JSON.stringify(each.body)}\n`).join("");

        return await this.#write(this.path(index, "otlp.jsonl"), text, files);
    }

    /** Write a running world's trace, its unfinished work logged first, answering the file. */
    async world(index: number, simulation: Simulation, files: FileSystem): Promise<string> {
        simulation.logUnfinished();

        return await this.write(index, simulation.telemetry, files);
    }

    /** Build in a world, failing with where the world's trace is once the build fails. */
    async build<Value>(
        simulation: Simulation,
        build: () => Promise<Value>,
        files: FileSystem,
    ): Promise<Value> {
        try {
            return await build();
        }
        // write the failed world's trace
        catch (error) {
            const file = await this.world(0, simulation, files);
            throw new Error(`building '${this.test}' failed, trace: '${file}'`, { cause: error });
        }
    }

    /** Write a store's objects whole as JSON, answering the file. */
    async writeObjects(index: number, rows: JsonValue, files: FileSystem): Promise<string> {
        const text = `${JSON.stringify(rows, null, 2)}\n`;

        return await this.#write(this.path(index, "objects.json"), text, files);
    }

    /** Write a file of the trace, making its directory first. */
    async #write(path: string, text: string, files: FileSystem): Promise<string> {
        await files.mkdir(dirname(path), { recursive: true });
        await files.writeTextFile(path, text);

        return path;
    }
}
