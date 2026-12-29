import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type {
    InputOptions,
    OutputAsset,
    OutputChunk,
    OutputOptions,
    Plugin,
    RolldownOutput,
} from "rolldown";
import { dev, type DevEngine } from "rolldown/experimental";
import { BuildError, bundleFailureOf } from "../error/index.ts";
import { present } from "@destack/schema";
import type { BundleManifest, BundleRecorder, ChunkFiles } from "./recorder.ts";

/** Vite's plugins that report on a whole build, which assume a full bundle a rebuild lacks. */
const BUILD_REPORT = /^(?:vite:license|vite:ssr-manifest|native:manifest|native:reporter)/u;

/** A bundle's output with the modules of the graph it was built from. */
export interface BuildWatchOutput {
    /** The chunks and every asset they reference. */
    readonly generated: readonly (OutputChunk | OutputAsset)[];
    /** The modules of the graph, as the build that made the output left it. */
    readonly modules: readonly string[];
    /** The files each chunk imports, by the chunk's file name. */
    readonly chunks: ReadonlyMap<string, ChunkFiles>;
}

/** An engine build's output or failure, with its graph's modules and its chunks' files. */
interface EngineOutput {
    /** The output or failure. */
    readonly result: RolldownOutput | Error;
    /** The modules of the graph. */
    readonly modules: readonly string[];
    /** What the chunks import, absent for a bundle without Vite. */
    readonly imports: BundleManifest | undefined;
}

/** A warm bundle that rebuilds the modules its watcher sees change. */
export class BuildWatch implements AsyncDisposable {
    /** The engine that rebuilds the bundle on file changes. */
    readonly #engine: DevEngine;
    /** The package directory the bundle's failures point into. */
    readonly #directory: string;
    /** The files the bundle's modules come from. */
    readonly #files: FileSystem;
    /** The telemetry each wait for an output logs to. */
    readonly #scope: TelemetryScope;
    /** The bytes of each package file when the bundle last loaded it, by path. */
    readonly #read: ReadonlyMap<string, Uint8Array>;
    /** The modules of the builds whose output waits, oldest first. */
    readonly #modules: (readonly string[])[];
    /** The recorder of a Vite bundle's stylesheets, absent for a bundle without Vite. */
    readonly #recorder: BundleRecorder | undefined;
    /** The newest file of each asset outputs still reference, by file name. */
    readonly #assets = new Map<string, OutputAsset>();
    /** The number of outputs the engine produced, a full build or a rebuild each. */
    #builds = 0;
    /** The output a bundle built before its engine started, taken by its first read. */
    #first: BuildWatchOutput | undefined;
    /** The newest output or failure. */
    #output: EngineOutput | undefined;
    /** The engine call running now, which a close waits for, as a close during one aborts. */
    #calling: Promise<unknown> = Promise.resolve();
    /** The failure of every wait once the bundle closed, absent while open. */
    #closed: Error | undefined;

    /** Wrap a started engine, its read bytes, its builds' modules, recorder and first output. */
    private constructor(
        engine: DevEngine,
        directory: string,
        environment: Environment<"files">,
        read: ReadonlyMap<string, Uint8Array>,
        modules: (readonly string[])[],
        recorder: BundleRecorder | undefined,
        first: BuildWatchOutput | undefined,
    ) {
        // wrap the engine, its files, its builds' modules, recorder and first output
        this.#engine = engine;
        this.#directory = directory;
        this.#files = environment.files;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        this.#read = read;
        this.#modules = modules;
        this.#recorder = recorder;
        this.#first = first;
    }

    /** Start a warm bundle reading each file it loads, with the recorder in its Vite options. */
    static async start(
        input: InputOptions,
        output: OutputOptions,
        directory: string,
        environment: Environment<"files">,
        recorder: BundleRecorder | undefined,
        first: BuildWatchOutput | undefined,
    ): Promise<BuildWatch> {
        // resolve the directory as rolldown resolves its module ids, so each path reads in one form
        const { files } = environment;
        const root = await files.realPath(directory);

        // read and watch each package file the bundle loads, and list the modules of each build
        const read = new Map<string, Uint8Array>();
        const modules: (readonly string[])[] = [];
        const reading: Plugin = {
            name: "@destack/build/read",
            load: {
                filter: {
                    id: new RegExp(`^${RegExp.escape(root)}/(?!.*/node_modules/)[^?]*$`, "u"),
                },
                async handler(id) {
                    // record the loaded bytes when present, leaving absent files to Rolldown's loader
                    this.addWatchFile(id);
                    const bytes = await files.readFile(id).catch(FileSystemError.absent);
                    if (bytes !== undefined) {
                        read.set(id, bytes);
                    }

                    return null;
                },
            },
            generateBundle: {
                order: "post",
                handler() {
                    modules.push([...this.getModuleIds()]);
                },
            },
        };

        // start the engine with its watcher on Vite's transforms, leaving out its build reports, handing each output to the bundle
        const received = { take: (_result: RolldownOutput | Error): void => undefined };
        const transforms = [input.plugins ?? []].flat().filter((plugin) => !isBuildReport(plugin));
        const plugins = [reading, ...transforms];
        const engine = await dev(
            { ...input, plugins, experimental: { ...input.experimental, incrementalBuild: true } },
            output,
            {
                onOutput: (result) => received.take(result),
                rebuildStrategy: "always",
                watch: { skipWrite: true },
            },
        );
        const watch = new BuildWatch(engine, root, environment, read, modules, recorder, first);
        received.take = (result) => watch.#take(result);
        await engine.run();

        return watch;
    }

    /** The number of outputs the engine produced, a full build or a rebuild each. */
    get builds(): number {
        return this.#builds;
    }

    /** Take the newest output once it reflects the files on disk, unless a rebuild restyled it. */
    async latest(): Promise<BuildWatchOutput> {
        // take the first output once
        const first = this.#first;
        if (first !== undefined) {
            this.#first = undefined;

            return first;
        }

        // wait for the newest output, which a close cancels even once it is ready
        await this.#settle();
        this.#requireOpen();

        // fail with a broken bundle's failure, else the newest build's failure
        const { result, modules, imports } = present(this.#output, "the output");
        if (BuildError.is(result, "BUNDLE_BROKEN")) {
            throw result;
        } else if (result instanceof Error) {
            throw bundleFailureOf(result, this.#directory);
        }

        // complete the output with the assets its chunks import
        const chunks = imports?.chunks ?? new Map<string, ChunkFiles>();

        return { generated: this.#complete(result.output, imports), modules, chunks };
    }

    /** Report whether a rebuild restyled the bundle, which only a new bundle builds right. */
    async isStale(): Promise<boolean> {
        return (await this.#recorder?.isStale()) === true;
    }

    /** Stop the engine and its watcher, failing the waits for an output it no longer makes. */
    async [Symbol.asyncDispose](): Promise<void> {
        // refuse later engine calls, which fails the waits for an output
        this.#closed = BuildError.of("BUILD_CANCELLED", "build was cancelled: its bundle closed");

        // stop the engine once its running call settled
        await this.#calling;
        await this.#engine.close();
    }

    /** Wait until the engine's newest output reflects the files as they read now. */
    async #settle(): Promise<void> {
        // wait for the build running now
        await this.#engineCall(() => this.#engine.ensureCurrentBuildFinish());

        // wait until the newest output reflects the files on disk, or a full build failed on them
        for (;;) {
            const output = this.#output;
            // build a failed output again in full, as its graph lacks the files that broke it
            if (output !== undefined && output.result instanceof Error) {
                await this.#rebuild();

                return;
            }
            // take a current output
            else if (output !== undefined && (await this.#isCurrent(output.modules))) {
                return;
            }
            // build in full, as the output answers the files on disk and the watcher only warms it
            else {
                this.#scope.log.debug("destack.bundle.waited", {
                    "destack.bundle.builds": this.#builds,
                });
                await this.#build();
            }
        }
    }

    /** Build the bundle again in full, breaking it when it still fails on a file it missed. */
    async #rebuild(): Promise<void> {
        // build in full
        this.#scope.log.debug("destack.bundle.rebuilt", { "destack.bundle.builds": this.#builds });
        await this.#build();

        // break a bundle that still fails on a file it read before that file changed
        const output = present(this.#output, "the output");
        const missed = await this.#missed();
        if (output.result instanceof Error && missed !== undefined) {
            const broken = BuildError.of(
                "BUNDLE_BROKEN",
                `bundle is broken: it missed a change to '${missed}'`,
                { cause: output.result },
            );
            this.#output = { ...output, result: broken, imports: undefined };
        }
    }

    /** Build in full once the running build finished, and wait for the full build. */
    async #build(): Promise<void> {
        // finish the running build, so the engine starts the full build at once
        await this.#engineCall(() => this.#engine.ensureCurrentBuildFinish());

        // build in full
        await this.#engineCall(() => this.#engine.triggerFullBuild());
        await this.#engineCall(() => this.#engine.ensureCurrentBuildFinish());
    }

    /** Call the engine unless closed, breaking the bundle once the engine fails outside a build. */
    async #engineCall<Value>(call: () => Value | Promise<Value>): Promise<Value> {
        // run it while open, noting it for a close to wait for
        this.#requireOpen();
        const running = Promise.try(call);
        this.#calling = running.then(
            () => undefined,
            () => undefined,
        );
        try {
            return await running;
        } catch (cause) {
            throw BuildError.of(
                "BUNDLE_BROKEN",
                "bundle is broken: its engine failed apart from a build",
                { cause },
            );
        }
    }

    /** Fail once the bundle closed. */
    #requireOpen(): void {
        if (this.#closed !== undefined) {
            throw this.#closed;
        }
    }

    /** Take an output with its modules and stylesheets. */
    #take(result: RolldownOutput | Error): void {
        // record each asset an output emits, from the engine's first full build on
        if (!(result instanceof Error)) {
            for (const entry of result.output) {
                if (entry.type === "asset") {
                    this.#assets.set(entry.fileName, entry);
                }
            }
        }

        // count the output, and take its build's modules, all of them once it failed
        this.#builds += 1;
        const isFailed = result instanceof Error;
        const modules = isFailed ? this.#modules.splice(0).flat() : this.#modules.shift();
        if (modules === undefined) {
            const broken = BuildError.of(
                "BUNDLE_BROKEN",
                "bundle is broken: output arrived without its modules",
            );
            this.#output = { result: broken, modules: [], imports: undefined };

            return;
        }

        // take the build's stylesheets, a failed take breaking the bundle
        try {
            const imports = this.#recorder?.take();
            this.#output = { result, modules, imports };
        } catch (cause) {
            const broken = BuildError.of("BUNDLE_BROKEN", "bundle is broken: its recorder failed", {
                cause,
            });
            this.#output = { result: broken, modules, imports: undefined };
        }
    }

    /** Add the assets an output's chunks import that its rebuild left out, and forget the rest. */
    #complete(
        generated: readonly (OutputChunk | OutputAsset)[],
        imports: BundleManifest | undefined,
    ): (OutputChunk | OutputAsset)[] {
        // take a bundle without Vite's records as it generated
        if (imports === undefined) {
            return [...generated];
        }

        // add each imported asset the rebuild left out
        const emitted = new Set(generated.map((entry) => entry.fileName));
        const restored = [...imports.assets]
            .filter((name) => !emitted.has(name))
            .map((name) => this.#restored(name));

        // forget the assets no chunk imports any more
        for (const name of this.#assets.keys()) {
            if (!imports.assets.has(name) && !emitted.has(name)) {
                this.#assets.delete(name);
            }
        }

        return [...generated, ...restored];
    }

    /** Read an asset an earlier build emitted, refusing the bundle when none did. */
    #restored(name: string): OutputAsset {
        const asset = this.#assets.get(name);
        if (asset === undefined) {
            throw BuildError.of(
                "BUNDLE_BROKEN",
                `cannot restore asset '${name}': the bundle never emitted it`,
            );
        }

        return asset;
    }

    /** Return a file the bundle read that now reads otherwise on disk, if any. */
    async #missed(): Promise<string | undefined> {
        // compare every file read with the disk, skipping deleted ones
        const changed = await Promise.all(
            [...this.#read].map(async ([id, bytes]) => {
                const current = (await this.#files.exists(id))
                    ? await this.#files.readFile(id)
                    : undefined;

                return current !== undefined && !Buffer.from(current).equals(bytes)
                    ? id
                    : undefined;
            }),
        );

        return changed.find((id) => id !== undefined);
    }

    /** Check that each file of an output's graph still reads as the bundle loaded it. */
    async #isCurrent(modules: readonly string[]): Promise<boolean> {
        const checks = modules.map(async (id) => {
            // compare a recorded file with the disk, a deleted one differing
            const bytes = this.#read.get(id);
            if (bytes === undefined) {
                return true;
            }
            const current = (await this.#files.exists(id))
                ? await this.#files.readFile(id)
                : undefined;

            return current !== undefined && Buffer.from(current).equals(bytes);
        });

        return (await Promise.all(checks)).every(Boolean);
    }
}

/** Report whether a plugin reports on a whole build, as Vite's manifest and license do. */
function isBuildReport(plugin: unknown): boolean {
    const name: unknown =
        typeof plugin === "object" && plugin !== null ? Reflect.get(plugin, "name") : undefined;

    return typeof name === "string" && BUILD_REPORT.test(name);
}
