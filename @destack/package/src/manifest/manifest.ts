import {
    canonicalize,
    Digest,
    type DigestCrypto,
    Instant,
    type JsonObject,
    JsonValue,
    schema,
    Version,
    Format,
} from "@destack/schema";
import {
    DeclarationName,
    DependencyName,
    Language,
    NpmPackage,
    PackageVersion,
    PackageRole,
    SideEffects,
} from "../definition/index.ts";
import { PackageError } from "../error/error.ts";
import { PackageFile } from "../file/file.ts";
import { PackageOutput } from "./output.ts";
import type { Runtime } from "../runtime/index.ts";

/** The format of a build's manifest. */
export const MANIFEST_FORMAT = new Format("@destack/package", "manifest", {
    current: 16,
    oldest: 14,
    written: 15,
    steps: {
        /** Give a scenario page the fixture apps it serves, none before the format listed them. */
        14: (value) => {
            // leave a manifest without outputs as written, which its schema then refuses
            const { outputs } = value;
            if (outputs === undefined || !JsonValue.isObject(outputs)) {
                return value;
            }

            // give each output's scenario page an empty list of fixture apps
            const upgraded = JsonValue.entries(outputs).map(
                ([name, output]): [string, JsonValue] => {
                    const scenario = JsonValue.isObject(output) ? output["scenario"] : undefined;

                    return JsonValue.isObject(output) &&
                        scenario !== undefined &&
                        JsonValue.isObject(scenario)
                        ? [name, { ...output, scenario: { ...scenario, fixtures: [] } }]
                        : [name, output];
                },
            );

            return { ...value, outputs: Object.fromEntries(upgraded) };
        },
        /** Give a build the dependencies it shares, none before the format listed them. */
        15: (value) => ({ ...value, shares: [] }),
    },
    downs: {
        /** Leave out the dependencies a build shares, which stores of the release before refuse. */
        16: ({ shares: _shares, ...value }) => value,
    },
});

/** The directory of a build's catalogs, which every runtime loads. */
export const CATALOG_DIRECTORY = "locale";

/** The portable structure of a package build manifest. */
const manifest = schema.object({
    /** The manifest's format, independent of the package version. */
    format: MANIFEST_FORMAT.field(),
    /** The package being built: a Destack package, or an npm release built as a unit. */
    package: schema.union([PackageVersion, NpmPackage]),
    /** What the package is, a library for an npm release. */
    role: PackageRole,
    /** The Destack version whose toolchain built it, and whose builtins it links. */
    destack: Version,
    /** The package's source language. */
    language: Language,
    /** Which of its modules run code on import, as its package.json declares them. */
    sideEffects: SideEffects,
    /** The Destack and npm packages it requires, by name, at their declared ranges. */
    requires: schema.record(DependencyName, schema.string().min(1)),
    /** The dependencies it shares with the code that loads it. */
    shares: schema.array(DependencyName),
    /** The list files of the build, each read on demand and verified by its digest. */
    lists: schema.object({
        /** The source, executable and asset files. */
        files: PackageFile,
        /** The source maps of generated files. */
        sourceMaps: PackageFile,
        /** The declarations the build's evaluation described, with the members they derive. */
        declarations: PackageFile,
        /** The relationships between the declarations and members, as edges. */
        relationships: PackageFile,
        /** The tables the package's object types keep in a database, by dialect. */
        tables: PackageFile,
        /** The files each output's runtime loads: its own, the package.json and the catalogs. */
        outputs: schema.record(DeclarationName, PackageFile),
        /** Each output's exports, read on demand. */
        exports: schema.record(DeclarationName, PackageFile),
    }),
    /** The digest of what dependents' compilations read of the build, which their keys include. */
    interface: Digest,
    /** Named outputs compiled from the package, each without its exports, which its list keeps. */
    outputs: schema.record(DeclarationName, PackageOutput.omit({ exports: true })),
});

/** The portable structure of a package build manifest. */
export const BuildManifest = Object.assign(manifest, {
    /** Report whether a build builds a Destack package, not an npm unit. */
    isPackage(value: BuildManifest): value is BuildManifest & { readonly package: PackageVersion } {
        return "id" in value.package;
    },

    /** List a build's outputs on a runtime. */
    outputs(value: BuildManifest, runtime: Runtime): BuildManifest["outputs"][string][] {
        return Object.values(value.outputs).filter((output) => output.runtime === runtime);
    },

    /** Digest a build's content: its manifest without the release's version and Destack. */
    async content(value: BuildManifest, crypto: DigestCrypto): Promise<Digest> {
        const { destack: _destack, ...rest } = value;
        const unversioned = BuildManifest.isPackage(value)
            ? { ...rest, package: { id: value.package.id, name: value.package.name } }
            : rest;

        return await Digest.json(unversioned, crypto);
    },

    /** Read the Destack package a build builds, refusing an npm unit's build. */
    package(value: BuildManifest): PackageVersion {
        // refuse an npm unit's build, which names no Destack package
        if (!BuildManifest.isPackage(value)) {
            const { name, version } = value.package;
            throw PackageError.of(
                "BUILD_INVALID",
                `'${name}@${version}' is invalid: an npm package build, not a Destack package build`,
            );
        }

        return value.package;
    },

    /** Serialize a manifest in the written format as the canonical bytes its digest names. */
    serialize(value: BuildManifest): Uint8Array<ArrayBuffer> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a manifest is JSON
        const written = MANIFEST_FORMAT.write(value as JsonObject);

        return new TextEncoder().encode(canonicalize(written));
    },

    /** Set the package of each table of a tables list to an identity where it is the owner's. */
    identifyTables(tables: JsonObject, owner: PackageVersion, identity: JsonObject): JsonObject {
        return Object.fromEntries(
            Object.entries(tables).map(([dialect, list]) => [
                dialect,
                list !== undefined && JsonValue.isArray(list)
                    ? list.map((entry) =>
                          JsonValue.isObject(entry)
                              ? PackageVersion.identify(entry, owner, identity)
                              : entry,
                      )
                    : list,
            ]),
        );
    },

    /** Read a manifest's bytes from a store that verified their digest, in the current format. */
    deserialize(bytes: Uint8Array<ArrayBuffer>): BuildManifest {
        // read the JSON its build wrote, in the format it wrote
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes a parsed manifest wrote
        const written = JSON.parse(text) as JsonObject;

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each step writes the next format's shape
        return MANIFEST_FORMAT.upgrade(written) as BuildManifest;
    },

    /** Convert a stored manifest's JSON of an older format in the range to the current one. */
    upgrade(value: unknown): unknown {
        // leave any value other than an object as written, which the schema then refuses
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return value;
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a stored manifest's object is parsed JSON
        return MANIFEST_FORMAT.upgrade(value as JsonObject);
    },
});

/** A package build description. */
export type BuildManifest = schema.Infer<typeof manifest>;

/** An immutable package's retrieval endpoint and manifest digest. */
export const PackageLocation = schema.object({
    /** Digest of the exact root manifest bytes. */
    manifest: Digest,
    /** Base URL serving this package's manifest, files and archive. */
    url: schema.url(),
    /** The expiry time in Unix milliseconds, absent for retained packages. */
    expiresAt: Instant.exactOptional(),
});
/** An immutable package's retrieval endpoint and manifest digest. */
export type PackageLocation = schema.Infer<typeof PackageLocation>;
