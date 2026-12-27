import type {} from "../definition/import-meta.ts";
import type { Crypto } from "@destack/environment";
import { found } from "@destack/schema";
import type { PackageVersion } from "../definition/package.ts";
import { Declaration } from "../graph/declaration.ts";
import { Moniker } from "../graph/moniker.ts";
import { BuildReader } from "./reader.ts";
import { BuildFileCache } from "./cache.ts";
import { type BuildContent, BuildWriter } from "./writer.ts";

/** The module declarations live in unless they name one, the package's entry. */
const ENTRY_MODULE = "src/index.ts";

/** The schema address of a build's destack.json in memory. */
const DEFINITION_SCHEMA = "https://destack.app/schemas/destack.json";

/** A declaration a build in memory writes, in its module. */
export type MemoryDeclaration = Pick<Declaration, "kind" | "name" | "provisioned"> & {
    /** The package defining the kind, parsed as an identifier. */
    readonly kindPackageId: string;
    /** The description, parsed as JSON its kind takes. */
    readonly description: Readonly<Record<string, unknown>>;
    /** The declaring module, the entry module when absent. */
    readonly module?: string;
};

/** Builds in memory: written with `BuildWriter`, read with a digest-checking `BuildReader`. */
export const MemoryBuild = {
    /** Write a build into memory from its files by package path and what its manifest records. */
    async write(
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        contents: Omit<BuildContent, "destack" | "sideEffects" | "singletons"> & {
            /** Which of its modules run code on import, every one unless given. */
            readonly sideEffects?: BuildContent["sideEffects"];
        },
        crypto: Crypto,
    ): Promise<BuildReader> {
        // write the files, then the format listing them
        const stored = new Map<string, Uint8Array<ArrayBuffer>>();
        const writer = new BuildWriter(
            {
                write: async (path, bytes) => {
                    stored.set(path, bytes);
                },
            },
            crypto,
        );
        for (const [path, bytes] of files) {
            await writer.write(path, bytes);
        }

        // record the package by its identity alone, as a build of its package.json does
        const owner = contents.package;
        const identity =
            "id" in owner
                ? { id: owner.id, name: owner.name, version: owner.version }
                : { name: owner.name, version: owner.version, integrity: owner.integrity };

        // read the written files back
        return new BuildReader(
            await writer.finish({
                sideEffects: true,
                singletons: [],
                ...contents,
                package: identity,
                destack: import.meta.destack.package.version,
            }),
            async (path) => new Blob([found(stored, path)]).stream(),
            crypto,
            new BuildFileCache(),
        );
    },

    /** Write a package's build declaring some declarations, each in its module. */
    async of(
        owner: PackageVersion,
        declared: readonly MemoryDeclaration[],
        crypto: Crypto,
        contents: Omit<
            BuildContent,
            "package" | "declarations" | "role" | "destack" | "sideEffects" | "singletons"
        > & {
            /** What the package is, an app unless given. */
            readonly role?: BuildContent["role"];
            /** Which of its modules run code on import, every one unless given. */
            readonly sideEffects?: BuildContent["sideEffects"];
            /** Further files by package path. */
            readonly files?: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
        } = {},
    ): Promise<BuildReader> {
        // write the package's npm and Destack definitions, as every build has, unless given
        const { files: further, role = "app", ...rest } = contents;
        const files = new Map(further);
        const encoder = new TextEncoder();
        const definitions = {
            "package.json": {
                name: owner.name,
                version: owner.version,
                type: "module",
                exports: {},
            },
            "destack.json": {
                $schema: DEFINITION_SCHEMA,
                id: owner.id,
                role,
                language: "typescript",
            },
        };
        for (const [path, definition] of Object.entries(definitions)) {
            if (!files.has(path)) {
                files.set(path, encoder.encode(JSON.stringify(definition)));
            }
        }

        // write the entry module every package has, then each declaring module with its declarations
        files.set(ENTRY_MODULE, files.get(ENTRY_MODULE) ?? encoder.encode("export {};\n"));
        const declarations: Declaration[] = [];
        for (const [path, values] of Map.groupBy(
            declared,
            (value) => value.module ?? ENTRY_MODULE,
        )) {
            files.set(path, new TextEncoder().encode("export {};\n"));
            for (const { module: _module, ...value } of values) {
                const symbol = Moniker.of({ packageId: owner.id, module: path, name: value.name });
                declarations.push(
                    Declaration.at(
                        symbol,
                        Declaration.omit({ moniker: true, symbol: true }).parse(value),
                    ),
                );
            }
        }

        // write each exported module
        for (const output of Object.values(rest.outputs ?? {})) {
            for (const { path } of Object.values(output.exports)) {
                files.set(path, files.get(path) ?? encoder.encode("export {};\n"));
            }
        }

        // record the package by its identity, name and version
        const { id, name, version } = owner;

        return await MemoryBuild.write(
            files,
            { ...rest, package: { id, name, version }, role, declarations },
            crypto,
        );
    },
};
