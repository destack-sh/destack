import type { Crypto } from "@destack/environment";
import { canonicalize, Digest, type JsonObject, type Version } from "@destack/schema";
import {
    type NpmPackage,
    type PackageId,
    PackageVersion,
    type PackageRole,
    type SideEffects,
} from "../definition/index.ts";
import type { Declaration } from "../graph/declaration.ts";
import type { Edge } from "../graph/edge.ts";
import { PackageError } from "../error/error.ts";
import { PackageFile } from "../file/file.ts";
import { MediaType } from "../file/media.ts";
import type { SourceMapReference } from "../source/map.ts";
import { CATALOG_DIRECTORY, MANIFEST_FORMAT, BuildManifest, type SpaceRole } from "./manifest.ts";
import { PackageOutput } from "./output.ts";
import { MANIFEST_PATH } from "./reader.ts";

/** The path of each list a build's manifest references, inside the build. */
export const MANIFEST_LISTS = {
    files: "manifest/files.json",
    sourceMaps: "manifest/sourceMaps.json",
    declarations: "manifest/declarations.json",
    relationships: "manifest/relationships.json",
} as const;

/** The directory of each static resource state, inside the build. */
const STATE_LISTS = "manifest/states";

/** The directory of each output's list of the files its runtime loads, inside the build. */
const OUTPUT_LISTS = "manifest/outputs";

/** The directory of each output's list of its exports, inside the build. */
const EXPORT_LISTS = "manifest/exports";

/** The files a runtime never loads: source maps and type declarations. */
const UNLOADED_PATTERN = /\.map$|\.d\.[cm]?ts$/u;

/** The package manifests a build retains, which define its exports, runtimes and stamps. */
const DEFINITION_FILES: ReadonlySet<string> = new Set(["package.json", "destack.json"]);

/** The manifest dependents' compilations read, as its package.json has the build's version. */
const DEFINITION_FILE = "destack.json";

/** Where a build writer keeps file bytes: a build directory, or memory. */
export interface BuildStorage {
    /** Keep a file's bytes at a package path. */
    readonly write: (path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
}

/** What a build's manifest records beside its files. */
export interface BuildContent {
    /** The package being built: a Destack package, or an npm release built as a unit. */
    readonly package: PackageVersion | NpmPackage;
    /** What the package is, a library for an npm release. */
    readonly role: PackageRole;
    /** How a space installs this build: as a server or a protocol, absent otherwise. */
    readonly space?: SpaceRole;
    /** The protocol packages this build implements, none when absent. */
    readonly protocols?: readonly PackageId[];
    /** The Destack version whose toolchain builds it, and whose builtins it links. */
    readonly destack: Version;
    /** Which of its modules run code on import, as its package.json declares them. */
    readonly sideEffects: SideEffects;
    /** The named outputs, none when absent. */
    readonly outputs?: Readonly<Record<string, PackageOutput>>;
    /** The packages it requires, by name, at their declared ranges, none when absent. */
    readonly requires?: Readonly<Record<string, string>>;
    /** The packages shared as one instance with the packages importing this package. */
    readonly singletons: readonly string[];
    /** The source maps of generated files, none when absent. */
    readonly sourceMaps?: readonly SourceMapReference[];
    /** The declarations the build's evaluation described, none when absent. */
    readonly declarations?: readonly Declaration[];
    /** The relationships between the declarations and members, none when absent. */
    readonly relationships?: readonly Edge[];
    /** The static resource states the package requires, by resource name, none when absent. */
    readonly states?: Readonly<Record<string, JsonObject>>;
    /** The digest of the modules a build extension's export loads, absent for other packages. */
    readonly extension?: Digest;
    /** The names of its files that dependents' compilations read, none when absent. */
    readonly interface?: readonly string[];
}

/** Write a build for `BuildReader`: its files, then its lists, then its manifest. */
export class BuildWriter {
    /** Where the bytes go. */
    readonly #storage: BuildStorage;
    /** The crypto digesting the written files. */
    readonly #crypto: Crypto;
    /** The written files, by package path. */
    readonly #files = new Map<string, PackageFile>();
    /** The writes of files' bytes under way, by package path. */
    readonly #writing = new Map<string, Promise<void>>();

    /** Write a build into storage, digesting its files with the crypto. */
    constructor(storage: BuildStorage, crypto: Crypto) {
        this.#storage = storage;
        this.#crypto = crypto;
    }

    /** Write a file once, accepting a second write of equal bytes. */
    async write(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<PackageFile> {
        // accept an equal file written before
        const file = await PackageFile.describe(path, MediaType.of(path), bytes, this.#crypto);
        if (this.#isWritten(file)) {
            await this.#writing.get(path);

            return file;
        }

        // record the file while its bytes are kept, so a concurrent equal write waits for them
        this.#files.set(path, file);
        const writing = this.#storage.write(path, bytes);
        this.#writing.set(path, writing);
        try {
            await writing;
        } catch (error) {
            // forget a file whose bytes were not kept
            this.#files.delete(path);
            throw error;
        } finally {
            this.#writing.delete(path);
        }

        return file;
    }

    /** Record a file in storage, such as compiler output, refusing other bytes at its path. */
    add(file: PackageFile): void {
        if (!this.#isWritten(file)) {
            this.#files.set(file.path, file);
        }
    }

    /** Report whether a file is written, or being written, at a path. */
    has(path: string): boolean {
        return this.#files.has(path);
    }

    /** Read the description of a written file. */
    file(path: string): PackageFile {
        const file = this.#files.get(path);
        if (file === undefined) {
            throw PackageError.of("FILE_INVALID", `build file '${path}' is invalid: unwritten`);
        }

        return file;
    }

    /** Write the lists, then the manifest listing them, and return the manifest's bytes. */
    async finish(contents: BuildContent): Promise<Uint8Array<ArrayBuffer>> {
        // write the lists, with the list of every file before them
        const files = [...this.#files.values()].toSorted((left, right) =>
            left.path < right.path ? -1 : Number(left.path > right.path),
        );
        // leave a Destack package's version out of its lists, as the manifest carries it
        const owner = contents.package;
        const { declarations, states: identifiedStates } =
            "id" in owner
                ? BuildWriter.#identified(contents, owner, { id: owner.id, name: owner.name })
                : { declarations: contents.declarations ?? [], states: contents.states ?? {} };
        const states: BuildManifest["lists"]["states"] = {};
        for (const [name, state] of Object.entries(identifiedStates)) {
            states[name] = await this.#writeJson(`${STATE_LISTS}/${name}.json`, state);
        }
        const lists = {
            files: await this.#writeJson(MANIFEST_LISTS.files, files),
            sourceMaps: await this.#writeJson(MANIFEST_LISTS.sourceMaps, contents.sourceMaps ?? []),
            declarations: await this.#writeJson(MANIFEST_LISTS.declarations, declarations),
            relationships: await this.#writeJson(
                MANIFEST_LISTS.relationships,
                contents.relationships ?? [],
            ),
            states,
        };

        // check each output, and list the files its runtime loads and its exports
        const outputs: BuildManifest["outputs"] = {};
        const loads: BuildManifest["lists"]["outputs"] = {};
        const exports: BuildManifest["lists"]["exports"] = {};
        const written = new Set(files.map((file) => file.path));
        for (const [name, output] of Object.entries(contents.outputs ?? {})) {
            const parsed = PackageOutput.parse(output);
            BuildWriter.#requirePages(parsed, written);
            const loaded = files.filter((file) =>
                BuildWriter.#isLoaded(file.path, output.directory),
            );
            loads[name] = await this.#writeJson(`${OUTPUT_LISTS}/${name}.json`, loaded);

            // list its exports beside the manifest, which reads them on demand
            const { exports: entries, ...stored } = parsed;
            exports[name] = await this.#writeJson(`${EXPORT_LISTS}/${name}.json`, entries);
            outputs[name] = stored;
        }

        // digest what dependents' compilations read of the build, with each output's files of those names
        const shared = new Set(contents.interface ?? []);
        const interfaceDigest = await Digest.json(
            {
                package: contents.package.name,
                definition: files.find((file) => file.path === DEFINITION_FILE)?.digest ?? null,
                requires: contents.requires ?? {},
                exports: Object.fromEntries(
                    Object.entries(contents.outputs ?? {}).map(([name, output]) => [
                        name,
                        {
                            runtime: output.runtime,
                            exports: Object.keys(output.exports).toSorted(),
                        },
                    ]),
                ),
                declarations: lists.declarations.digest,
                extension: contents.extension ?? null,
                files: files
                    .filter((file) => shared.has(file.path.slice(file.path.lastIndexOf("/") + 1)))
                    .map((file) => [file.path, file.digest]),
            },
            this.#crypto,
        );

        // write the manifest last, which makes the build readable
        const protocols = contents.protocols ?? [];
        const manifest: BuildManifest = {
            format: MANIFEST_FORMAT.tag,
            package: contents.package,
            role: contents.role,
            ...(contents.space === undefined ? {} : { space: contents.space }),
            ...(protocols.length === 0 ? {} : { protocols: [...protocols] }),
            destack: contents.destack,
            language: "typescript",
            sideEffects: contents.sideEffects,
            requires: contents.requires ?? {},
            singletons: [...contents.singletons],
            lists: { ...lists, outputs: loads, exports },
            interface: interfaceDigest,
            outputs,
        };
        const bytes = BuildManifest.write(manifest);
        await this.#storage.write(MANIFEST_PATH, bytes);

        return bytes;
    }

    /** Set an identity on the declarations and states that are the owner's. */
    static #identified(
        contents: Pick<BuildContent, "declarations" | "states">,
        owner: PackageVersion,
        identity: JsonObject,
    ): {
        readonly declarations: readonly Declaration[];
        readonly states: Readonly<Record<string, JsonObject>>;
    } {
        // set the identity on each declaration and each state that is the owner's
        const declarations = (contents.declarations ?? []).map((declaration) => ({
            ...declaration,
            description: PackageVersion.identify(declaration.description, owner, identity),
        }));
        const states = Object.fromEntries(
            Object.entries(contents.states ?? {}).map(([name, state]) => [
                name,
                BuildManifest.identifyState(name, state, owner, identity),
            ]),
        );

        return { declarations, states };
    }

    /** Refuse a page whose file is missing. */
    static #requirePages(output: PackageOutput, written: ReadonlySet<string>): void {
        // refuse a missing file
        for (const page of PackageOutput.pages(output)) {
            const missing = page.paths.find((path) => !written.has(path));
            if (missing !== undefined) {
                throw PackageError.of(
                    "VIEW_INVALID",
                    `view '${page.name}' is invalid: its file '${missing}' is missing`,
                );
            }
        }
    }

    /** Report whether an output's runtime loads a file: its code, its definitions or a catalog. */
    static #isLoaded(path: string, directory: string): boolean {
        const isOwn = path.startsWith(`${directory}/`) && !UNLOADED_PATTERN.test(path);

        return isOwn || DEFINITION_FILES.has(path) || path.startsWith(`${CATALOG_DIRECTORY}/`);
    }

    /** Report whether a file was written with these bytes, refusing other bytes at its path. */
    #isWritten(file: PackageFile): boolean {
        const previous = this.#files.get(file.path);
        if (previous !== undefined && previous.digest !== file.digest) {
            throw PackageError.of(
                "FILE_INVALID",
                `build file '${file.path}' is invalid: conflicts with another file at its path`,
            );
        }

        return previous !== undefined;
    }

    /** Write a description as canonical JSON, whose bytes depend on its value alone. */
    #writeJson(path: string, value: unknown): Promise<PackageFile> {
        return this.write(path, new TextEncoder().encode(canonicalize(value)));
    }
}
