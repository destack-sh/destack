import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { Once } from "@destack/environment";
import type { Module } from "../graph/module.ts";
import type { BuildReader } from "../manifest/reader.ts";
import { type FrameModule, StackFrame } from "./frame.ts";

/** Resolves a build's stack frames through its source maps and code graph. */
export class Stack {
    /** The build the frames ran, whose sources the frames point into. */
    readonly #reader: Pick<BuildReader, "load">;
    /** Loaders for each generated file's source map, by build-relative generated path. */
    readonly #mapLoaders: ReadonlyMap<string, () => Promise<Uint8Array<ArrayBuffer>>>;
    /** Parsed source maps by generated path, each read once. */
    readonly #maps = new Map<string, Once<TraceMap>>();
    /** The graph file of each module of the build, by package-relative path. */
    readonly #graph: ReadonlyMap<string, Module>;
    /** The located modules by path, each read once, absent for a path outside the index. */
    readonly #modules = new Map<string, Once<FrameModule | undefined>>();

    /** Resolve frames through a build, its source maps and its modules' graph files. */
    constructor(
        reader: Pick<BuildReader, "load">,
        maps: ReadonlyMap<string, () => Promise<Uint8Array<ArrayBuffer>>>,
        modules: readonly Module[],
    ) {
        // index the map loaders and graph modules by path
        this.#reader = reader;
        this.#mapLoaders = maps;
        this.#graph = new Map(modules.map((module) => [module.path, module]));
    }

    /** Symbolicate and attribute each frame through the build's source maps and graph. */
    async resolve(frames: readonly StackFrame[]): Promise<StackFrame[]> {
        return Promise.all(
            frames.map(async (frame) => {
                // map a generated frame to its source, then attribute an in-app frame to its symbol
                const mapped = await this.#symbolicate(frame);
                const located =
                    mapped.path === undefined ? undefined : await this.#module(mapped.path);

                return located === undefined ? mapped : StackFrame.attribute(mapped, located);
            }),
        );
    }

    /** Map one frame through the source map of the generated file it ran. */
    async #symbolicate(frame: StackFrame): Promise<StackFrame> {
        // leave a frame already mapped to a source path, or when no maps are attached
        if (frame.path !== undefined || this.#mapLoaders.size === 0) {
            return frame;
        }

        // find the generated file the frame's file ends with
        const file = pathOf(frame.file);
        let generated: string | undefined;
        let load: (() => Promise<Uint8Array<ArrayBuffer>>) | undefined;
        for (const [candidate, loader] of this.#mapLoaders) {
            if (file.endsWith(candidate)) {
                generated = candidate;
                load = loader;
                break;
            }
        }
        if (generated === undefined || load === undefined) {
            return { ...frame, isInApp: false };
        }

        // map the position to its original source
        const once = this.#maps.get(generated) ?? new Once<TraceMap>();
        this.#maps.set(generated, once);
        const map = await once.get(
            async () => new TraceMap(new TextDecoder().decode(await load())),
        );
        const original = originalPositionFor(map, {
            line: frame.line,
            column: frame.column - 1,
        });
        if (original.source === null || original.line === null || original.column === null) {
            return { ...frame, isInApp: false };
        }

        // keep the package's own sources as in app, leaving dependencies out
        const path = sourcePath(original.source);

        return {
            ...(original.name === null ? frame : { ...frame, function: original.name }),
            file: frame.file,
            line: original.line,
            column: original.column + 1,
            path,
            isInApp: !path.includes("node_modules/"),
        };
    }

    /** Locate a module of the graph: its symbols, its declarations and its lines. */
    #module(path: string): Promise<FrameModule | undefined> {
        // read each path once
        const once = this.#modules.get(path) ?? new Once<FrameModule | undefined>();
        this.#modules.set(path, once);

        return once.get(async () => {
            // leave a path the graph lacks, else read its source's lines
            const module = this.#graph.get(path);
            if (module === undefined) {
                return undefined;
            }
            const source = new TextDecoder().decode(await this.#reader.load(path));

            return { module, lines: StackFrame.lineStarts(source) };
        });
    }
}

/** Read a frame file's path, a URL's path name or a plain path. */
function pathOf(file: string): string {
    return URL.canParse(file) ? new URL(file).pathname : file;
}

/** Read a source map source as a package-relative path. */
function sourcePath(source: string): string {
    return source.replace(/^(?:\.\.\/)+/u, "").replace(/^\.\//u, "");
}
