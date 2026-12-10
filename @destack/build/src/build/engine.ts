import type { FileSystem } from "@destack/environment";
import { DependencyName } from "@destack/package";
import { Resolver } from "@destack/package/resolver";
import { schema, Version } from "@destack/schema";

/** The engine a build runs on: its packages' directories and the version they resolve at. */
const engine = schema.object({
    /** The directories of the engine's packages by name, which every importer resolves to. */
    packages: schema.record(DependencyName, schema.string()).readonly(),
    /** The version the engine's packages and other unversioned source packages resolve at. */
    version: Version,
});

/** The engine a build runs on: its packages' directories and the version they resolve at. */
export const BuildEngine = Object.assign(engine, {
    /** Read the engine a resolver resolves to. */
    of(resolver: Resolver): BuildEngine {
        return { packages: Object.fromEntries(resolver.packages), version: resolver.source };
    },

    /** Open a resolver on the engine with a tree's builds over it, at the given versions. */
    resolver(
        value: BuildEngine,
        files: FileSystem,
        versions: Readonly<Record<string, Version>> = {},
        tree: Readonly<Record<string, string>> = {},
    ): Resolver {
        return new Resolver(files, {
            packages: new Map(Object.entries({ ...value.packages, ...tree })),
            source: value.version,
            versions,
        });
    },
});
/** The engine a build runs on. */
export type BuildEngine = schema.Infer<typeof engine>;
