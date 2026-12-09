import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FileSystem } from "@destack/environment";
import { type DependencyRelease, PackageJson } from "@destack/package";
import type { PackageBuildOptions } from "../build/build.ts";
import type { BuildReader } from "@destack/package/manifest";
import { Workspace, type WorkspaceCompilers } from "../dependency/workspace.ts";
import { BuildError } from "../error/index.ts";
import { Project, readLockfile, readPackageJson } from "../source/index.ts";
import { LocalBuildStore } from "../store/local.ts";
import { Resolver } from "@destack/package/resolver";

/** A package copied for one test, built on its workspace closure's stored members. */
export class PackageCopy implements AsyncDisposable {
    /** The temporary directory with the copy, its builds and their trees. */
    readonly directory: string;
    /** The copied package. */
    readonly source: string;
    /** The builds of the members it depends on, as its build takes them. */
    readonly dependencies: Readonly<Record<string, DependencyRelease>>;
    /** The directories of the engine's packages by name, which the copy builds on. */
    readonly engine: Readonly<Record<string, string>>;
    /** The store of the members' builds. */
    readonly store: LocalBuildStore;
    /** The compilers building the copy into the store. */
    readonly #compilers: WorkspaceCompilers;

    /** Store a copied package, its dependencies' builds and the compilers building it. */
    private constructor(
        directory: string,
        source: string,
        dependencies: Readonly<Record<string, DependencyRelease>>,
        engine: Readonly<Record<string, string>>,
        compilers: WorkspaceCompilers,
    ) {
        // store the copy, its dependencies, its engine and the compilers with their store
        this.directory = directory;
        this.source = source;
        this.dependencies = dependencies;
        this.engine = engine;
        this.store = compilers.store;
        this.#compilers = compilers;
    }

    /** Copy a package beside its workspace's lockfile and store its members. */
    static async open(fixture: URL, compilers: WorkspaceCompilers): Promise<PackageCopy> {
        // copy the package without its installed tree, beside a link to its workspace's lockfile
        const { files } = compilers.store.environment;
        const origin = fileURLToPath(fixture);
        const lockfile = await readLockfile(origin, files);
        const temporary = await files.makeTemporaryDirectory("destack-test-source-");
        const directory = await files.realPath(temporary);
        const source = join(directory, "source");
        await copySource(origin, source, files);
        await files.symlink(join(lockfile.directory, "bun.lock"), join(directory, "bun.lock"));

        // link each dependency it declares to its workspace member, as an install does
        const members = new Map(
            Object.entries(lockfile.workspaces).flatMap(([path, member]) =>
                member.name === undefined ? [] : [[member.name, join(lockfile.directory, path)]],
            ),
        );
        const resolver = await Resolver.host(files, import.meta.destack.package.version);
        const packageJson = await readPackageJson(source, files, {}, resolver.packages);
        const imported = await Project.imports(source, packageJson, resolver.packages, files);
        const declared = [
            ...PackageJson.runtimeDependencies(packageJson),
            ...Object.keys(imported),
            ...Object.keys(packageJson.devDependencies),
        ];
        for (const name of new Set(declared)) {
            const member = members.get(name);
            if (member === undefined) {
                throw BuildError.of("MEMBER_NOT_FOUND", `workspace member '${name}' not found`);
            }
            const link = join(source, "node_modules", name);
            await files.mkdir(dirname(link), { recursive: true });
            await files.symlink(member, link);
        }

        // store the members it depends on
        const workspace = await Workspace.open(source, compilers, { resolver });
        const workspacePackage = await workspace.package();
        const dependencies = await workspacePackage.storeDependencies({});
        const engine = Object.fromEntries(resolver.packages);

        return new PackageCopy(directory, source, dependencies, engine, compilers);
    }

    /** Build the copy on its dependencies' builds with its warm compiler. */
    async build(
        request: Omit<PackageBuildOptions, "directory" | "dependencies" | "links" | "engine">,
    ): Promise<BuildReader> {
        // build the copy on its dependencies with the warm compiler
        const { source, dependencies, engine } = this;
        const options = { ...request, directory: source, dependencies, links: {}, engine };
        const built = await this.#compilers.use(source, (compiler) => compiler.build(options));

        return built.build;
    }

    /** Remove the copy, its builds and their trees. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.store.environment.files.remove(this.directory, { recursive: true });
    }
}

/** Copy a package's files into a new directory, never walking into installed trees. */
export async function copySource(
    origin: string,
    destination: string,
    files: FileSystem,
): Promise<void> {
    // create the directory, then copy each entry but installed trees, walking into directories
    await files.mkdir(destination, { recursive: true });
    const entries = await files.readDirectory(origin);
    for (const entry of entries.filter((each) => each.name !== "node_modules")) {
        const source = join(origin, entry.name);
        const target = join(destination, entry.name);
        if (entry.kind === "directory") {
            await copySource(source, target, files);
        } else if (entry.kind === "symlink") {
            await files.symlink(await files.readLink(source), target);
        } else if (entry.kind === "file") {
            await files.copyFile(source, target);
        } else {
            throw BuildError.of(
                "ASSET_INVALID",
                `package source entry '${source}' is invalid: its kind ${entry.kind} is not supported`,
            );
        }
    }
}
