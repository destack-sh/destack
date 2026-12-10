import { join } from "node:path";
import type { BuildReader } from "@destack/package/manifest";
import { fileURLToPath } from "node:url";
import { BuildEngine, CompilerPool, outputsOf, type PackageBuildOptions } from "@destack/build";
import { readPackageJson } from "@destack/build/local";
import type { DependencyRelease } from "@destack/package";
import { BuildManifest } from "@destack/package/manifest";
import { Resolver } from "@destack/package/resolver";
import { Digest, schema, Version } from "@destack/schema";
import { testHost } from "@destack/test/host";

/** The version the fixture sources declare. */
export const FIXTURE_VERSION = "2026.9.0";

/** The versions of the answer package the setup builds, in release order. */
export const ANSWER_VERSIONS = [FIXTURE_VERSION, "2026.9.1", "2026.10.0"];

/** A version of the answer package after its releases, which the setup builds no release of. */
export const UNRELEASED_VERSION = "2026.9.2";

/** The workspace's lockfile, which fixture copies link to beside them. */
const WORKSPACE_LOCKFILE = fileURLToPath(new URL("../../../../bun.lock", import.meta.url));

/** The fixture packages: real package sources under tests/fixture called `@example/<name>`. */
export type FixturePackage = "answer" | "greeting";

/** A copy of a fixture package's source, built on the run's compilers into the persistent store. */
export class FixtureSource {
    /** The fixture package. */
    readonly name: FixturePackage;
    /** The directory with the copy, beside a link to the workspace's lockfile. */
    readonly directory: string;
    /** The compilers building the copy into the store. */
    readonly #compilers: CompilerPool;

    /** Take a copy and the compilers building it. */
    private constructor(name: FixturePackage, directory: string, compilers: CompilerPool) {
        this.name = name;
        this.directory = directory;
        this.#compilers = compilers;
    }

    /** Copy a fixture package's source below a directory, beside the workspace's lockfile. */
    static async open(
        name: FixturePackage,
        parent: string,
        compilers: CompilerPool,
    ): Promise<FixtureSource> {
        // copy the source, and link the workspace's lockfile beside it as the compilers locate workspaces by it
        const directory = join(parent, name, "source");
        const { files } = testHost();
        await files.mkdir(join(parent, name), { recursive: true });
        await files.copy(fileURLToPath(new URL(`./${name}/`, import.meta.url)), directory);
        await files.symlink(WORKSPACE_LOCKFILE, join(parent, name, "bun.lock"));

        return new FixtureSource(name, directory, compilers);
    }

    /** Build each version on the releases it depends on, which the store has. */
    async build(
        releases: readonly BuildReader[],
        versions: readonly string[],
    ): Promise<BuildReader[]> {
        // resolve each release it depends on by its manifest
        const declaration = schema
            .jsonObject()
            .parse(await readJson(join(this.directory, "package.json")));
        const dependencies = await resolveReleases(releases, declaration);

        // build one unbundled module per runtime the package ships, as a build worker does
        const outputs = Object.fromEntries(
            Object.entries(
                outputsOf(
                    await readPackageJson(
                        this.directory,
                        await Resolver.host(testHost().files, import.meta.destack.package.version),
                    ),
                ),
            ).map(([name, { kind, runtime }]) => [name, { kind, runtime }]),
        );

        // build each version on the host's engine
        const resolver = await Resolver.host(testHost().files, import.meta.destack.package.version);
        const engine = BuildEngine.of(resolver);
        const name = schema.string().parse(declaration["name"]);
        const builds: BuildReader[] = [];
        for (const version of versions) {
            const given = { [name]: Version.parse(version) };
            builds.push(
                await this.#build({
                    outputs,
                    dependencies,
                    links: {},
                    engine,
                    mode: "release",
                    versions: given,
                }),
            );
        }

        return builds;
    }

    /** Build the copy with a warm compiler of the pool. */
    async #build(request: Omit<PackageBuildOptions, "directory">): Promise<BuildReader> {
        // build the copy with a warm compiler, taking its stored build
        const options = { ...request, directory: this.directory };
        const built = await this.#compilers.use(this.directory, (compiler) =>
            compiler.build(options),
        );

        return built.build;
    }
}

/** Read a JSON file. */
export async function readJson(path: string): Promise<unknown> {
    return JSON.parse(await testHost().files.readTextFile(path));
}

/** Resolve each Destack dependency a declaration lists to the release built of it. */
async function resolveReleases(
    releases: readonly BuildReader[],
    declaration: Readonly<Record<string, unknown>>,
): Promise<Record<string, DependencyRelease>> {
    // find each declared dependency's release, and resolve it by its manifest's digest
    const declared = schema
        .record(schema.string(), schema.string())
        .parse(declaration["dependencies"] ?? {});
    const resolved: Record<string, DependencyRelease> = {};
    for (const name of Object.keys(declared)) {
        const release = releases.find((each) => each.manifest.package.name === name);
        if (release === undefined) {
            throw new TypeError(`fixture has no release of '${name}'`);
        }
        const bytes = BuildManifest.serialize(release.manifest);
        resolved[name] = {
            kind: "destack",
            package: BuildManifest.package(release.manifest),
            manifest: await Digest.of(bytes, testHost().crypto),
        };
    }

    return resolved;
}
