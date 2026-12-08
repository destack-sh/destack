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
    current: 11,
    oldest: 11,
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
    }),
    /** The digest of what dependents' compilations read of the build, which their keys include. */
    interface: Digest,
    /** Named outputs compiled from the package. */
    outputs: schema.record(DeclarationName, PackageOutput),
});

/** The portable structure of a package build manifest. */
export const BuildManifest = Object.assign(manifest, {
    /** Report whether a build builds a Destack package, not an npm unit. */
    isPackage(value: BuildManifest): value is BuildManifest & { readonly package: PackageVersion } {
        return "id" in value.package;
    },

    /** List a build's outputs on a runtime. */
    outputs(value: BuildManifest, runtime: Runtime): PackageOutput[] {
        return Object.values(value.outputs).filter((output) => output.runtime === runtime);
    },

    /** List the packages a build imports on a runtime. */
    dependencies(value: BuildManifest, runtime: Runtime): string[] {
        const imported = BuildManifest.outputs(value, runtime).flatMap((output) => [
            ...Object.keys(output.peers),
            ...Object.values(output.exports).flatMap((exported) =>
                exported.imports.map((specifier) => DependencyName.of(specifier)),
            ),
        ]);

        return [...new Set(imported)];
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

    /** Serialize a manifest as its canonical bytes, whose digest identifies the build. */
    serialize(value: BuildManifest): Uint8Array<ArrayBuffer> {
        return new TextEncoder().encode(canonicalize(value));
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

    /** Read a manifest's bytes from a store that verified their digest, as its build wrote them. */
    deserialize(bytes: Uint8Array<ArrayBuffer>): BuildManifest {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes a parsed manifest wrote
        return JSON.parse(text) as BuildManifest;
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
