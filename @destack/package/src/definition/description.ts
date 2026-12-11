import { type JsonObject, type JsonValue, schema, Version } from "@destack/schema";
import { DependencyName, PackageVersion } from "./package.ts";
import { PackageDefinition } from "./definition.ts";
import { SideEffects } from "./effect.ts";
import { PackageError } from "../error/error.ts";

/** Dependency requirements keyed by their imported package names. */
const REQUIREMENTS = schema.record(DependencyName, schema.string().min(1));

/** A package export path, conditional mapping, or fallback list. */
export type PackageExport =
    | string
    | null
    | PackageExport[]
    | {
          [condition: string]: PackageExport;
      };

/** The recursive export format used by package.json. */
export const PackageExport: schema.Schema<PackageExport> = schema.lazy(() =>
    schema.union([
        schema.string().min(1),
        schema.null(),
        schema.array(PackageExport),
        schema.record(schema.string().min(1), PackageExport),
    ]),
);

/** The settings npm publishes a package with, its package.json's `publishConfig`. */
export const PublishConfiguration = schema.looseObject({
    /** Whether the package is public or restricted to its owners. */
    access: schema.enum(["public", "restricted"]).exactOptional(),
});
/** The settings npm publishes a package with. */
export type PublishConfiguration = schema.Infer<typeof PublishConfiguration>;

/** A package's package.json, with its destack.json as its definition. */
const packageJson = schema.object({
    /** The stable package ID, current name, and version. */
    package: PackageVersion,
    /** Destack language, targets, workloads, and compute settings. */
    definition: PackageDefinition,
    /** Authored exports, retaining conditional order and fallback lists. */
    exports: PackageExport.exactOptional(),
    /** The commands the package installs, each its source module by command name. */
    bin: schema.record(schema.string().min(1), schema.string().min(1)),
    /** Required runtime dependencies. */
    dependencies: REQUIREMENTS,
    /** Dependencies supplied by the consuming package. */
    peerDependencies: REQUIREMENTS,
    /** Optional peer declarations keyed by dependency name. */
    peerDependenciesMeta: schema.record(
        DependencyName,
        schema.object({
            /** Whether consumers may omit this peer. */
            optional: schema.boolean().exactOptional(),
        }),
    ),
    /** Optional runtime dependencies, overriding matching dependencies. */
    optionalDependencies: REQUIREMENTS,
    /** The engines the package runs on by name, each at a range, such as `destack`. */
    engines: schema.record(schema.string().min(1), schema.string().min(1)),
    /** Dependencies used to develop and build the package. */
    devDependencies: REQUIREMENTS,
    /** Which modules run code on import, every one by default, as npm reads it. */
    sideEffects: SideEffects.default(true),
    /** The settings npm publishes it with, absent for none. */
    publishConfig: PublishConfiguration.exactOptional(),
});

/** The start of a range selecting a package of the same workspace, as Bun and pnpm write it. */
const WORKSPACE_RANGE = "workspace:";

/** The tag npm clients install by default, taken for an unlinked workspace dependency. */
const DEFAULT_TAG = "latest";

/** The range any version satisfies, taken for an unlinked workspace peer. */
const ANY_RANGE = "*";

/** The fields of a package file listing dependencies by range. */
const DEPENDENCY_FIELDS = [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
    "devDependencies",
] as const;

/** A field of a package file listing dependencies by range. */
type DependencyField = (typeof DEPENDENCY_FIELDS)[number];

/** A package's package.json, with its destack.json as its definition. */
export const PackageJson = Object.assign(packageJson, {
    /** List the names a package file requires from its own workspace. */
    workspace(authored: JsonObject): string[] {
        const names = DEPENDENCY_FIELDS.flatMap((field) => {
            const ranges = REQUIREMENTS.safeParse(authored[field]);

            return ranges.success
                ? Object.entries(ranges.data).flatMap(([name, range]) =>
                      range.startsWith(WORKSPACE_RANGE) ? [name] : [],
                  )
                : [];
        });

        return [...new Set(names)].toSorted();
    },

    /** Write a package file as released: each workspace range as its tag, a peer's as a range. */
    release(authored: JsonObject, versions: Readonly<Record<string, string>>): JsonObject {
        const released: { [field: string]: JsonValue | undefined } = { ...authored };
        for (const field of DEPENDENCY_FIELDS) {
            const ranges = REQUIREMENTS.safeParse(authored[field]);
            if (ranges.success) {
                released[field] = Object.fromEntries(
                    Object.entries(ranges.data).map(([name, range]) => [
                        name,
                        range.startsWith(WORKSPACE_RANGE)
                            ? releasedRange(versions[name], field)
                            : range,
                    ]),
                );
            }
        }

        return released;
    },

    /** List the names a package requires at runtime: its dependencies, peers and optional ones. */
    runtimeDependencies(requirements: RuntimeRequirements): string[] {
        const required = Object.keys({
            ...requirements.dependencies,
            ...requirements.optionalDependencies,
        });

        return [...required, ...PackageJson.peers(requirements)];
    },
    /** Read the range each runtime dependency is required at, a metadata-only peer at any. */
    ranges(requirements: RuntimeRequirements): Record<string, string> {
        return Object.fromEntries(
            PackageJson.runtimeDependencies(requirements).map((name) => [
                name,
                requirements.optionalDependencies?.[name] ??
                    requirements.dependencies?.[name] ??
                    requirements.peerDependencies?.[name] ??
                    ANY_RANGE,
            ]),
        );
    },
    /** List the peers a package declares, an optional peer its metadata alone lists among them. */
    peers(requirements: RuntimeRequirements): string[] {
        const required = { ...requirements.dependencies, ...requirements.optionalDependencies };
        const declared = { ...requirements.peerDependencies, ...requirements.peerDependenciesMeta };

        return Object.keys(declared).filter((name) => !Object.hasOwn(required, name));
    },
    /** Refuse a package on the engine read without one, or listing one of the engine's packages. */
    requireEngine(value: PackageJson, engine: ReadonlyMap<string, string>): void {
        // leave a package off the engine, and refuse one on the engine read without an engine
        const { name } = value.package;
        if (value.engines["destack"] === undefined) {
            return;
        } else if (engine.size === 0) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `package '${name}' is invalid: declares engines.destack, read without an engine`,
            );
        }

        // refuse an engine package listed as a dependency, as the engine provides it
        const listed = DEPENDENCY_FIELDS.flatMap((field) => Object.keys(value[field]));
        const provided = listed.find((each) => engine.has(each));
        if (provided !== undefined) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `package '${name}' is invalid: lists engine package '${provided}', which the engine provides`,
            );
        }
    },
    /** Refuse a share that is neither the package itself nor one of its runtime dependencies. */
    requireShares(value: PackageJson): void {
        // find a share outside the package and its runtime dependencies
        const { name } = value.package;
        const required = new Set([name, ...PackageJson.runtimeDependencies(value)]);
        const stray = (value.definition.shares ?? []).find((each) => !required.has(each));
        if (stray !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `share '${stray}' of '${name}' is invalid: not a runtime dependency`,
            );
        }
    },
    /** Decide whether a package runs without a dependency, an optional one or optional peer. */
    isOptional(value: RuntimeRequirements, name: string): boolean {
        // accept an optional dependency, which overrides a matching dependency
        if (value.optionalDependencies?.[name] !== undefined) {
            return true;
        }

        // accept an optional peer the package does not also require
        const isRequired = value.dependencies?.[name] !== undefined;
        const isOptionalPeer = value.peerDependenciesMeta?.[name]?.optional === true;

        return !isRequired && isOptionalPeer;
    },
});

/** A package's package.json, with its destack.json as its definition. */
export type PackageJson = schema.Infer<typeof packageJson>;

/** The runtime dependency groups of a package.json, each absent when it declares none. */
export const RuntimeRequirements = schema.looseObject({
    /** The required dependencies. */
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    /** The dependencies a dependent supplies. */
    peerDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    /** The peer metadata, which may list an optional peer alone. */
    peerDependenciesMeta: schema
        .record(schema.string(), schema.looseObject({ optional: schema.boolean().exactOptional() }))
        .exactOptional(),
    /** The optional dependencies. */
    optionalDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The runtime dependency groups of a package.json, each absent when it declares none. */
export type RuntimeRequirements = schema.Infer<typeof RuntimeRequirements>;

/** Write what a release requires a workspace package at: a peer's range, else a tag. */
function releasedRange(version: string | undefined, field: DependencyField): string {
    // range a peer from its linked release on, else at any version, as a peer range is no tag
    if (field === "peerDependencies") {
        return version !== undefined && Version.isRelease(version) ? `>=${version}` : ANY_RANGE;
    }
    // pin source at its exact version
    else if (version !== undefined && !Version.isRelease(version)) {
        return version;
    }
    // take the default tag for a released or unlinked package, which the lock pins
    else {
        return DEFAULT_TAG;
    }
}
