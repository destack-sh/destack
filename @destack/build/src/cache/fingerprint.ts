import { fileURLToPath } from "node:url";
import { isBuiltin } from "node:module";
import { dirname, extname, join, sep } from "node:path";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import { Digest, schema } from "@destack/schema";
import { Install } from "@destack/update";
import { MANIFEST_FORMAT } from "@destack/package/manifest";
import { BuildError } from "../error/index.ts";

/** The entry a compiler process starts from, whose npm releases identify the compiler. */
const COMPILER_ENTRY = new URL("../main.ts", import.meta.url);

/** The lazy module describing a package's declarations, loaded only when a build declares some. */
const DESCRIBE_ENTRY = new URL("../build/describe.ts", import.meta.url);

/** The key of the compiler's output: a raise makes every compiled build and local store stale. */
export const COMPILER_CACHE_KEY = 46;

/** The key of the npm conversion's output: a raise makes every converted release stale. */
export const CONVERSION_CACHE_KEY = 13;

/** The npm releases converting npm packages: the bundler and the CommonJS lexer. */
const CONVERSION_RELEASES: ReadonlySet<string> = new Set(["rolldown", "cjs-module-lexer"]);

/** An entry's hashbang line, which Bun runs past but its scanner refuses. */
const HASHBANG = /^#!.*/u;

/** The extensions Bun loads as data, whose modules import nothing, as its loaders define them. */
const DATA_EXTENSIONS: ReadonlySet<string> = new Set([
    ".json",
    ".jsonc",
    ".toml",
    ".yaml",
    ".yml",
    ".txt",
]);

/** The loader Bun's transpiler reads a module with, by file extension. */
const LOADERS: Readonly<Record<string, "ts" | "tsx" | "js" | "jsx">> = {
    ".ts": "ts",
    ".mts": "ts",
    ".cts": "ts",
    ".tsx": "tsx",
    ".js": "js",
    ".mjs": "js",
    ".cjs": "js",
    ".jsx": "jsx",
};

/** The name of the package a module belongs to, and the version a released one has. */
const ModulePackage = schema.looseObject({
    name: schema.string(),
    version: schema.string().exactOptional(),
});

/** The fingerprint of this process's compiler and npm conversion, which build keys read. */
export class CompilerFingerprint {
    /** The files and process the compiler is read through. */
    readonly environment: Environment<"files" | "process" | "host">;
    /** The digest of the compiler, read once. */
    #digest: Promise<Digest> | undefined;
    /** The digest of the declaration describer, read once. */
    #describe: Promise<Digest> | undefined;
    /** The digest of the npm conversion, read once. */
    #conversion: Promise<Digest> | undefined;
    /** The npm releases and source digest of the modules the compiler's entry loads, read once. */
    #modules: Promise<CompilerModules> | undefined;

    /** Read the compiler through an environment. */
    private constructor(environment: Environment<"files" | "process" | "host">) {
        this.environment = environment;
    }

    /** Read the compiler through an environment. */
    static of(environment: Environment<"files" | "process" | "host">): CompilerFingerprint {
        return new CompilerFingerprint(environment);
    }

    /** Digest a file's bytes, null for a missing file. */
    async #file(path: string): Promise<string | null> {
        try {
            return await Digest.of(
                await this.environment.files.readFile(path),
                this.environment.crypto,
            );
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return null;
            }
            throw error;
        }
    }

    /** Identify the compiler, once, as its code stays loaded. */
    digest(): Promise<Digest> {
        this.#digest ??= this.#identifyCompiler();

        return this.#digest;
    }

    /** Identify the declaration describer, once, for builds that declare Destack entities. */
    describe(): Promise<Digest> {
        this.#describe ??= this.#identifyDescribe();

        return this.#describe;
    }

    /** Identify the npm conversion, once, as its code stays loaded. */
    conversion(): Promise<Digest> {
        this.#conversion ??= this.#identifyConversion();

        return this.#conversion;
    }

    /** Identify the npm conversion by its executable, else Bun, its modules and their releases. */
    async #identifyConversion(): Promise<Digest> {
        // identify a release's conversion as its compiler
        if (this.environment.process.runtime.isStandalone) {
            return await this.digest();
        }

        // identify Bun, the compiler's version and the releases the conversion runs
        const { releases } = await this.#compilerModules();
        const conversion = releases.filter((release) =>
            CONVERSION_RELEASES.has(release.slice(0, release.lastIndexOf("@"))),
        );

        return await Digest.json(
            {
                version: CONVERSION_CACHE_KEY,
                manifest: MANIFEST_FORMAT.tag,
                bun: this.environment.process.runtime.revision,
                releases: await Digest.json(conversion, this.environment.crypto),
            },
            this.environment.crypto,
        );
    }

    /** Identify the compiler by its version and runtime, with its toolchain or its npm releases. */
    async #identifyCompiler(): Promise<Digest> {
        // identify a release's compiler by its version, its runtime's build and the toolchain manifest it ships
        const { runtime, executable } = this.environment.process;
        if (runtime.isStandalone) {
            const resources = Install.resources(executable);
            const manifest = Install.toolchainManifest(this.environment.host.architecture);

            return await Digest.json(
                {
                    version: COMPILER_CACHE_KEY,
                    bun: runtime.revision,
                    toolchain: await this.#file(join(resources, manifest)),
                },
                this.environment.crypto,
            );
        }

        // identify the compiler's version, Bun, its npm releases and its source modules
        const { releases, source } = await this.#compilerModules();

        return await Digest.json(
            {
                version: COMPILER_CACHE_KEY,
                bun: runtime.revision,
                releases: await Digest.json(releases, this.environment.crypto),
                source,
            },
            this.environment.crypto,
        );
    }

    /** Identify the declaration describer by its executable, else Bun, its modules and releases. */
    async #identifyDescribe(): Promise<Digest> {
        // identify a release's describer as its compiler
        if (this.environment.process.runtime.isStandalone) {
            return await this.digest();
        }

        // identify the describer's version, Bun, its npm releases and its source modules
        const { releases, source } = await CompilerFingerprint.modules(
            fileURLToPath(DESCRIBE_ENTRY),
            this.environment,
        );

        return await Digest.json(
            {
                version: COMPILER_CACHE_KEY,
                bun: this.environment.process.runtime.revision,
                releases: await Digest.json(releases, this.environment.crypto),
                source,
            },
            this.environment.crypto,
        );
    }

    /** Read the modules the compiler's entry loads, once. */
    #compilerModules(): Promise<CompilerModules> {
        this.#modules ??= CompilerFingerprint.modules(
            fileURLToPath(COMPILER_ENTRY),
            this.environment,
            new Set([fileURLToPath(DESCRIBE_ENTRY)]),
        );

        return this.#modules;
    }

    /** Read the modules an entry loads, following its imports: npm releases and a source digest. */
    static async modules(
        entry: string,
        environment: Environment<"files">,
        stop: ReadonlySet<string> = new Set(),
    ): Promise<CompilerModules> {
        // follow each source's imports once, keeping a module under node_modules as its release
        const { files, crypto } = environment;
        const releases = new Set<string>();
        const sources: Digest[] = [];
        const visited = new Set<string>(stop);
        const pending = [entry];
        for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
            if (visited.has(file)) {
                continue;
            }
            visited.add(file);
            const owner = file.split(sep).includes("node_modules")
                ? await CompilerFingerprint.#package(file, files)
                : undefined;
            // keep an installed release by its name and version, without reading its modules
            if (owner?.version !== undefined) {
                releases.add(`${owner.name}@${owner.version}`);
            }
            // digest a source and follow its imports
            else {
                const text = await files.readTextFile(file);
                sources.push(await Digest.of(text, crypto));
                pending.push(...CompilerFingerprint.#imports(text, file));
            }
        }

        // digest the sources in a stable order, independent of the checkout's location
        const source = await Digest.json(sources.toSorted(), crypto);

        return { releases: [...releases].toSorted(), source };
    }

    /** Resolve the imports Bun loads of a module to files, leaving runtime modules out. */
    static #imports(text: string, file: string): string[] {
        // read a data module as importing nothing
        if (DATA_EXTENSIONS.has(extname(file))) {
            return [];
        }

        // scan the module past its hashbang as Bun's transpiler loads it
        const loader = LOADERS[extname(file)];
        if (loader === undefined) {
            throw BuildError.of(
                "INVARIANT_BROKEN",
                `the toolchain loads a module Bun cannot scan: '${file}'`,
            );
        }
        const scanned = text.replace(HASHBANG, "");
        const imports = new Bun.Transpiler({ loader }).scanImports(scanned);

        // resolve each import but runtime modules
        return imports.flatMap(({ path: specifier }) => {
            const isRuntime =
                isBuiltin(specifier) || specifier.startsWith("bun:") || specifier === "bun";

            return isRuntime ? [] : [Bun.resolveSync(specifier, dirname(file))];
        });
    }

    /** Find the package a module belongs to: its name and a release's version. */
    static async #package(
        file: string,
        files: FileSystem,
    ): Promise<{ readonly name: string; readonly version?: string }> {
        // take the nearest manifest declaring a package
        for (
            let directory = dirname(file);
            dirname(directory) !== directory;
            directory = dirname(directory)
        ) {
            const text = await files
                .readTextFile(join(directory, "package.json"))
                .catch((error: unknown) => {
                    if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                        return undefined;
                    }
                    throw error;
                });
            const parsed =
                text === undefined ? undefined : ModulePackage.safeParse(JSON.parse(text));
            if (parsed?.success === true) {
                return parsed.data;
            }
        }
        throw BuildError.of(
            "DEPENDENCY_INVALID",
            `module '${file}' is invalid: undeclared by any package`,
        );
    }
}

/** The modules a compiler entry loads: its npm releases and its source digest. */
export interface CompilerModules {
    /** The npm releases the entry loads, as `name@version`, sorted. */
    readonly releases: readonly string[];
    /** The digest of the source modules the entry loads, sorted by their digests. */
    readonly source: Digest;
}
