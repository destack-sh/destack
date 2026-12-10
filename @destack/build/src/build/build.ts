import { BuildError } from "../error/index.ts";
import { BuildEngine } from "./engine.ts";
import {
    type DependencyRelease,
    PackageDefinition,
    type PackageJson,
    TEST_EXPORT,
} from "@destack/package";
import type { LocalBuildStore } from "../store/local.ts";
import { mapExports } from "../source/source.ts";
import type { BundleMode } from "@destack/package/build";
import { HOST_RUNTIME, Runtime } from "@destack/package/runtime";
import { type Digest, schema, type Version } from "@destack/schema";
import { join, resolve } from "node:path";
import type { Environment, FileSystem } from "@destack/environment";
import {
    BuildListCache,
    BuildReader,
    MANIFEST_PATH,
    BuildManifest,
    type PackageOutput,
} from "@destack/package/manifest";
import type { PackageFile } from "@destack/package/file";
import { digestFile } from "./directory.ts";
import { PackageError } from "@destack/package/error";

/** A build in a directory: its manifest, its files and their reader. */
export class BuildCopy implements AsyncDisposable {
    /** The package build manifest. */
    readonly manifest: BuildManifest;
    /** Directory containing the complete distribution. */
    readonly directory: string;
    /** Whether disposal removes the result directory. */
    readonly ownership: "temporary" | "retained";
    /** Selective access to the build's description files. */
    readonly reader: BuildReader;
    /** The files the directory lives in. */
    readonly #files: FileSystem;

    /** Store a build directory's reader, and whether disposal removes the directory. */
    constructor(
        reader: BuildReader,
        directory: string,
        ownership: "temporary" | "retained",
        files: FileSystem,
    ) {
        // store the reader with its manifest, the directory and whether the build removes it
        this.reader = reader;
        this.manifest = reader.manifest;
        this.directory = directory;
        this.ownership = ownership;
        this.#files = files;
    }

    /** Remove only this instance's temporary results. */
    async [Symbol.asyncDispose](): Promise<void> {
        if (this.ownership === "temporary") {
            await this.#files.remove(this.directory, { recursive: true, force: true });
        }
    }

    /** Write a stored build's files and manifest into a directory. */
    static async restore(
        store: LocalBuildStore,
        digest: Digest,
        destination: string,
    ): Promise<BuildCopy> {
        // clone the files, then write the manifest listing them
        const { files } = store.environment;
        const reader = await store.contents(digest);
        const { manifest } = reader;
        await store.place(
            (await reader.references()).map((file) => ({
                file,
                destination: join(destination, file.path),
            })),
        );
        await files.writeFile(join(destination, MANIFEST_PATH), BuildManifest.serialize(manifest), {
            createNew: true,
        });

        // read the written build back
        const written = await BuildReader.openDirectory(
            destination,
            files,
            store.environment.crypto,
            new BuildListCache(),
        );

        return new BuildCopy(written, destination, "temporary", files);
    }

    /** Read a distributed build and verify its files. */
    static async read(directory: string, environment: Environment<"files">): Promise<BuildCopy> {
        // follow verified file references without retaining source or executable contents
        const { files, crypto } = environment;
        const reader = await BuildReader.openDirectory(
            directory,
            files,
            crypto,
            new BuildListCache(),
        );
        const { manifest } = reader;
        const list = await reader.references();

        // reject ambiguous paths and outputs before opening source and executable files
        const paths = requireDistinctPaths(list);
        requireSeparateOutputs(manifest, paths);
        const outputs = await Promise.all(
            Object.keys(manifest.outputs).map((name) => reader.output(name)),
        );
        const references = outputs.flatMap((output) => exportedPaths(manifest, output));
        for (const source of await reader.sourceMaps()) {
            references.push(source.generated, source.map);
        }
        for (const path of references) {
            if (!paths.has(path)) {
                throw PackageError.of("FILE_INVALID", `build file '${path}' is invalid: missing`);
            }
        }

        // verify distributed bytes without retaining complete files in memory
        for (const file of list) {
            const { digest, size } = await digestFile(resolve(directory, file.path), environment);
            if (size !== file.size || digest !== file.digest) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `file '${file.path}' is invalid: its contents differ`,
                );
            }
        }

        return new BuildCopy(reader, directory, "retained", files);
    }
}

/** Refuse the manifest path, a duplicate path or a file below another, returning the paths. */
function requireDistinctPaths(list: readonly PackageFile[]): Set<string> {
    // refuse reserved and duplicate paths
    const paths = new Set<string>();
    for (const file of list) {
        if (file.path === MANIFEST_PATH || file.path.startsWith(`${MANIFEST_PATH}/`)) {
            throw PackageError.of("FILE_INVALID", `build path '${file.path}' is invalid: reserved`);
        }
        if (paths.has(file.path)) {
            throw PackageError.of("FILE_INVALID", `file '${file.path}' is invalid: a duplicate`);
        }
        paths.add(file.path);
    }

    // refuse a file whose parent directory is also a file
    for (const path of paths) {
        for (const parent of parents(path)) {
            if (paths.has(parent)) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `file '${parent}' is invalid: also a directory`,
                );
            }
        }
    }

    return paths;
}

/** Refuse outputs sharing or nesting directories, or a directory that is a file. */
function requireSeparateOutputs(manifest: BuildManifest, paths: ReadonlySet<string>): void {
    // refuse two outputs in one directory
    const directories = new Set<string>();
    for (const output of Object.values(manifest.outputs)) {
        if (directories.has(output.directory)) {
            throw PackageError.of(
                "FILE_INVALID",
                `output directory '${output.directory}' is invalid: a duplicate`,
            );
        }
        directories.add(output.directory);
    }

    // refuse an output directory below a file or below another output's directory
    for (const directory of directories) {
        for (const path of [...parents(directory), directory]) {
            if (paths.has(path)) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `output directory '${path}' is invalid: a file`,
                );
            }
            if (path !== directory && directories.has(path)) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `output directory '${path}' is invalid: overlaps '${directory}'`,
                );
            }
        }
    }
}

/** List an output's exported files, refusing one outside its directory. */
function exportedPaths(manifest: BuildManifest, output: PackageOutput): string[] {
    // refuse exports outside the output's directory
    const exported = Object.values(output.exports).map((entry) => entry.path);
    for (const path of exported) {
        if (!path.startsWith(`${output.directory}/`)) {
            throw PackageError.of(
                "FILE_INVALID",
                `export '${path}' is invalid: outside its output`,
            );
        }
    }

    return exported;
}

/** List the directories above a package path, outermost first. */
function parents(path: string): string[] {
    // join each leading run of segments
    const segments = path.split("/");
    const found: string[] = [];
    for (let count = 1; count < segments.length; count++) {
        found.push(segments.slice(0, count).join("/"));
    }

    return found;
}

/** Compilation settings for a named package output. */
export const ModuleOptions = schema.object({
    /** Compile package modules. */
    kind: schema.literal("module"),
    /** The runtime the output is compiled for. */
    runtime: Runtime,
    /** Package-relative module or HTML entries, absent to compile the package exports. */
    entries: schema.record(schema.string(), schema.string()).readonly().exactOptional(),
    /** Minify generated browser code with Vite's minifier, by default in a release. */
    minify: schema.boolean().exactOptional(),
    /** Public URL prefix used by browser assets. */
    base: schema.string().exactOptional(),
});
/** Compilation settings for a named package output. */
export type ModuleOptions = schema.Infer<typeof ModuleOptions>;

/** Inputs to a package build. */
export interface PackageBuildOptions {
    /** The source package directory, unchanged for the duration of this build. */
    directory: string;
    /** The module outputs to compile, by name. */
    outputs: Readonly<Record<string, ModuleOptions>>;
    /** Exact dependency releases selected by the package resolver. */
    dependencies: Readonly<Record<string, DependencyRelease>>;
    /** The build each requirement of a dependency's build resolves to, as its image links it. */
    links: Readonly<Record<Digest, Readonly<Record<string, Digest>>>>;
    /** The engine the build runs on. */
    engine: BuildEngine;
    /** Cancel compilation and terminate its subprocesses. */
    signal?: AbortSignal;
    /** The longest a compilation may take, in milliseconds, absent for no deadline. */
    timeout?: number;
    /** Whether the build develops the package, with scenario pages, or releases it. */
    mode: BundleMode;
    /** The versions the build releases its source packages at, by package name. */
    versions?: Readonly<Record<string, Version>>;
    /** The workspace members among the dependencies, free to import internal exports. */
    members?: readonly string[];
}

/** List the module outputs a package ships, or the ones a build selects. */
export function outputsOf(
    packageJson: PackageJson,
    names?: readonly string[],
): Readonly<Record<string, ModuleOptions>> {
    // read the runtimes every export but the test layer compiles for
    const runtimes = new Set(
        Object.keys(mapExports(packageJson))
            .filter((name) => name !== TEST_EXPORT)
            .flatMap((name) => PackageDefinition.runtimes(packageJson.definition, name)),
    );

    // compile each as one module named after it, in the runtimes' declared order
    const implied = Object.fromEntries(
        Runtime.options
            .filter((runtime) => runtimes.has(runtime))
            .map((runtime) => [runtime, { kind: "module" as const, runtime }]),
    );
    if (names === undefined) {
        return implied;
    }

    // select the named outputs, refusing a name the exports imply no output for
    const unknown = names.filter((name) => !Object.hasOwn(implied, name));
    if (unknown.length > 0) {
        throw BuildError.of(
            "OUTPUT_INVALID",
            `output '${unknown.join(", ")}' is invalid: unknown to the package`,
        );
    }

    return Object.fromEntries(Object.entries(implied).filter(([name]) => names.includes(name)));
}

/** List the outputs a package's dependents build against: the host's, and those it lacks. */
export function interfaceOutputsOf(
    packageJson: PackageJson,
): Readonly<Record<string, ModuleOptions>> {
    // take the host runtime, and every runtime of an export without a host module
    const runtimes = new Set<Runtime>([HOST_RUNTIME]);
    for (const name of Object.keys(mapExports(packageJson))) {
        const declared =
            name === TEST_EXPORT ? [] : PackageDefinition.runtimes(packageJson.definition, name);
        if (!declared.includes(HOST_RUNTIME)) {
            declared.forEach((runtime) => runtimes.add(runtime));
        }
    }

    // select the package's outputs on those runtimes
    return Object.fromEntries(
        Object.entries(outputsOf(packageJson)).filter(([, output]) => runtimes.has(output.runtime)),
    );
}
