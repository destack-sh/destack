import {
    Digest,
    type DigestCrypto,
    Instant,
    type JsonObject,
    JsonValue,
    schema,
    Version,
    Format,
    canonicalize,
} from "@destack/schema";
import {
    DeclarationName,
    DependencyName,
    Language,
    NpmPackage,
    PackageId,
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
    current: 3,
    oldest: 3,
});

/** How a space installs a build: as a server or through a protocol's server. */
export const SpaceRole = schema.enum(["server", "protocol"]);
/** How a space installs a build: as a server or through a protocol's server. */
export type SpaceRole = schema.Infer<typeof SpaceRole>;

/** The directory of a build's catalogs, which every runtime loads. */
export const CATALOG_DIRECTORY = "locale";

/** The manifest format header checked before trusting a digest-verified manifest. */
const MANIFEST_HEADER = schema.looseObject({ format: schema.string() });

/** The UTF-8 encoder writing canonical manifest bytes. */
const MANIFEST_ENCODER = new TextEncoder();

/** The strict UTF-8 decoder reading verified manifest bytes. */
const MANIFEST_DECODER = new TextDecoder("utf-8", { fatal: true });

/** The portable structure of a package build manifest. */
const manifest = schema.object({
    /** The manifest's format, independent of the package version. */
    format: MANIFEST_FORMAT.field(),
    /** The package being built: a Destack package, or an npm release built as a unit. */
    package: schema.union([PackageVersion, NpmPackage]),
    /** What the package is, a library for an npm release. */
    role: PackageRole,
    /** How a space installs this build: as a server or a protocol, absent otherwise. */
    space: SpaceRole.exactOptional(),
    /** The protocol packages this build implements, absent when none. */
    protocols: schema.array(PackageId).exactOptional(),
    /** The Destack version whose toolchain built it, and whose builtins it links. */
    destack: Version,
    /** The package's source language. */
    language: Language,
    /** Which of its modules run code on import, as its package.json declares them. */
    sideEffects: SideEffects,
    /** The Destack and npm packages it requires, by name, at their declared ranges. */
    requires: schema.record(DependencyName, schema.string().min(1)),
    /** The packages shared as one instance with the packages importing this package. */
    singletons: schema.array(DependencyName),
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
        /** The static resource states the package's declarations require, by resource name. */
        states: schema.record(DeclarationName, PackageFile),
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

    /** Set the package of each owned entry of a resource state to an identity. */
    identifyState(
        name: string,
        state: JsonObject,
        owner: PackageVersion,
        identity: JsonObject,
    ): JsonObject {
        // identify the tables of the main database state
        const tables = name === "main" ? state["tables"] : undefined;
        if (tables !== undefined && JsonValue.isObject(tables)) {
            return {
                ...state,
                tables: BuildManifest.identifyTables(tables, owner, identity),
            };
        }

        return state;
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

    /** Write a new build's manifest as canonical bytes. */
    write(value: BuildManifest): Uint8Array<ArrayBuffer> {
        return MANIFEST_ENCODER.encode(canonicalize(value));
    },

    /** Read a manifest's bytes from a store that verified their digest. */
    deserialize(bytes: Uint8Array<ArrayBuffer>): BuildManifest {
        // refuse a manifest of another format, whose fields differ
        const text = MANIFEST_DECODER.decode(bytes);
        const parsed: unknown = JSON.parse(text);
        const { format } = MANIFEST_HEADER.parse(parsed);
        if (format !== MANIFEST_FORMAT.tag) {
            throw PackageError.of(
                "BUILD_INVALID",
                `manifest is invalid: its format is '${format}', not '${MANIFEST_FORMAT.tag}'`,
            );
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes a parsed manifest wrote
        return parsed as BuildManifest;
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
