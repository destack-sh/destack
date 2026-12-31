import { PackageModule } from "@destack/package";
import { dirname, join, relative, sep } from "node:path";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import {
    DependencyName,
    PackageDefinition,
    PackageJson,
    PackageId,
    PackageRole,
    RuntimeRequirements,
    type DependencyPackage,
    DependencyRelease,
} from "@destack/package";
import {
    BuildFileCache,
    BuildReader,
    MANIFEST_PATH,
    BuildManifest,
    type PackageOutput,
} from "@destack/package/manifest";
import type { PackageFile } from "@destack/package/file";
import { HOST_RUNTIME, Runtime } from "@destack/package/runtime";
import { runtimeConditions } from "@destack/package/build";
import { Catalog } from "@destack/locale";
import { Digest, present, schema } from "@destack/schema";
import { compileCatalogs } from "../build/catalog.ts";
import { BunLockfile, locateWorkspace } from "@destack/package/bun";
import { BuildError } from "../error/index.ts";
import type { LocalBuildStore } from "../store/local.ts";

/** The key of the tree layout: a raise makes every realized tree stale. */
export const TREE_CACHE_KEY = 8;

/** Per-store caches of immutable build tree metadata and workspace installations. */
export interface BuildTreeCache {
    /** Authored package.json per immutable build manifest digest. */
    readonly authored: Map<Digest, Promise<schema.Infer<typeof AuthoredPackage>>>;
    /** Workspace lockfile and Bun store index per workspace, lockfile stamp and engine map. */
    readonly installations: Map<string, Promise<WorkspaceInstall>>;
    /** Materialized Destack package metadata per immutable directory path. */
    readonly packages: Map<string, Promise<BuildTreePackage>>;
}

/** How a workspace installed npm packages: for its members, and where it put each one. */
interface WorkspaceInstall {
    /** The workspace's members, whose builds link the npm packages it installed. */
    readonly members: ReadonlySet<string>;
    /** Find where it installed an owner's npm package, absent for a missing optional one. */
    readonly find: (
        owner: string,
        name: string,
        release: DependencyPackage,
        isRequired: boolean,
    ) => Promise<string | undefined>;
}

/** A Destack dependency taken by its build. */
export type DependencyBuild = Extract<DependencyRelease, { readonly kind: "destack" }>;

/** The exports of a materialized dependency: each subpath's declarations and modules by runtime. */
const MaterializedExports = schema.record(
    schema.string().min(1),
    schema.record(schema.string().min(1), schema.string().min(1)),
);

/** The package.json a build ships, its exports pointing at authored sources. */
const AuthoredPackage = RuntimeRequirements.extend({
    exports: schema.record(
        schema.string().min(1),
        schema.union([schema.string().min(1), schema.object({ types: schema.string().min(1) })]),
    ),
});

/** The file a Destack package declares itself in, a source member and its builds alike. */
const DEFINITION_FILE = "destack.json";

/** The directory package managers install under; links outside it point to source. */
export const NODE_MODULES = "node_modules";

/** The package.json a materialized dependency has. */
const MaterializedPackage = schema.looseObject({
    name: schema.string().min(1),
    exports: MaterializedExports,
});

/** A tree's package as a store records it: its directory, and a Destack build's id and exports. */
export const BuildTreePackage = schema.object({
    /** The package's directory. */
    directory: schema.string().min(1),
    /** The Destack build's id, role, exports and internal subpaths, none for an npm package. */
    build: schema
        .object({
            /** The package's id. */
            id: PackageId,
            /** The package's role. */
            role: PackageRole,
            /** The package's runtime exports. */
            exports: MaterializedExports,
            /** The runtimes each export declares. */
            runtimes: schema.record(schema.string().min(1), schema.array(Runtime)),
            /** The subpaths only its workspace members import. */
            internal: schema.array(schema.string()),
        })
        .nullable(),
});

/** A tree's package as a store records it. */
export type BuildTreePackage = schema.Infer<typeof BuildTreePackage>;

/** What a tree places: whole builds for a compile, or a running closure's outputs. */
export type TreeScope =
    | {
          /** A compile's tree, placing whole builds. */
          readonly kind: "compile";
      }
    | {
          /** A running tree. */
          readonly kind: "run";
          /** The runtime whose outputs the tree places. */
          readonly runtime: Runtime;
          /** The builds to place, a workload's closure. */
          readonly closure: ReadonlySet<string>;
      };

/** A build a materialization visited: where its tree goes and the packages it links. */
interface TreeVisit {
    /** The package's name. */
    readonly name: string;
    /** The build. */
    readonly entry: DependencyRelease;
    /** The build's manifest and files. */
    readonly reader: BuildReader;
    /** The directory its tree goes in. */
    readonly root: string;
    /** The packages it requires at run time, placed by the tree or not. */
    readonly required: readonly string[];
    /** The build each required package the tree places resolves to, by name. */
    readonly links: Readonly<Record<string, Digest>>;
    /** The directory the workspace installed each other npm package it links, by name. */
    readonly installed: ReadonlyMap<string, string>;
}

/** The builds of a package's Destack dependencies, materialized as a node_modules tree. */
export class BuildTree {
    /** Each dependency's directory, and a Destack build's id and exports, by package name. */
    readonly packages: Readonly<Record<string, BuildTreePackage>>;
    /** The directory of each dependency's build or npm package, by package name. */
    readonly directories: Readonly<Record<string, string>>;
    /** The id of each placed Destack build, by package name. */
    readonly ids: ReadonlyMap<string, PackageId>;
    /** The dependencies in the importer's workspace, free to import internal subpaths. */
    readonly #members: ReadonlySet<string>;
    /** The real root directories this tree's packages link to, resolved once. */
    #roots: Promise<readonly string[]> | undefined;

    /** Open a tree from its packages as a store records them, and its workspace members. */
    private constructor(
        packages: Readonly<Record<string, BuildTreePackage>>,
        members: ReadonlySet<string>,
        roots?: readonly string[],
    ) {
        // take the packages and members, and index their directories and build ids
        const entries = Object.entries(packages);
        this.packages = packages;
        this.directories = Object.fromEntries(
            entries.map(([name, entry]) => [name, entry.directory]),
        );
        this.ids = new Map(
            entries.flatMap(([name, entry]) =>
                entry.build === null ? [] : [[name, entry.build.id]],
            ),
        );
        this.#members = members;
        this.#roots = roots === undefined ? undefined : Promise.resolve(roots);
    }

    /** Materialize the builds a package compiles against in the store's trees, once each. */
    static async install(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        links: Readonly<Record<Digest, Readonly<Record<string, Digest>>>>,
        engine: Readonly<Record<string, string>>,
        directory: string,
        store: LocalBuildStore,
    ): Promise<BuildTree> {
        // find the workspace the tree serves
        const workspace = await BuildTree.#workspace(directory, store.environment.files);

        // place the dependencies and every build their images link
        const builds = Object.values(dependencies);
        const named = new Set(builds.map((build) => build.manifest));
        const linked = new Set(Object.values(links).flatMap((each) => Object.values(each)));
        for (const digest of [...linked].filter((each) => !named.has(each))) {
            const { package: built } = await store.get(digest);
            builds.push(
                "id" in built
                    ? { kind: "destack", package: built, manifest: digest }
                    : { kind: "npm", package: built, manifest: digest },
            );
        }

        // resolve each requirement through its build's image, else by name among the dependencies
        const resolve = (build: Digest, name: string) =>
            links[build]?.[name] ?? dependencies[name]?.manifest;
        const scope = { kind: "compile" } as const;

        // place them in the install's span, counting the builds
        return await store.scope.span(
            "destack.dependency.install",
            { "destack.dependency.builds": builds.length },
            () =>
                BuildTree.materialize(store, builds, resolve, store.trees, scope, {
                    workspace,
                    engine,
                }),
        );
    }

    /** Write builds once each under a directory, each linked to the builds it requires. */
    static async materialize(
        store: LocalBuildStore,
        builds: readonly DependencyRelease[],
        resolve: (build: Digest, name: string) => Digest | undefined,
        directory: string,
        scope: TreeScope,
        options: {
            /** The workspace whose Bun store links its members' npm packages, else the entries. */
            readonly workspace?: string | undefined;
            /** The directories of the engine's packages by name. */
            readonly engine?: Readonly<Record<string, string>>;
        } = {},
    ): Promise<BuildTree> {
        // take the builds the tree places
        const { files, crypto } = store.environment;
        const { workspace } = options;
        const { treeCache } = store;
        const installation =
            workspace === undefined
                ? undefined
                : await BuildTree.#cachedInstallation(
                      workspace,
                      options.engine ?? {},
                      files,
                      treeCache.installations,
                  );
        const placed = new Map(
            builds
                .filter((entry) => scope.kind === "compile" || scope.closure.has(entry.manifest))
                .map((entry) => [entry.manifest, entry] as const),
        );

        // log the tree's kind, its workspace and the packages it places
        store.scope.log.info("destack.build.tree.materialized", {
            "destack.build.tree.kind": scope.kind,
            "destack.build.tree.workspace": workspace ?? "none",
            "destack.package.names": [...placed.values()]
                .map((entry) => entry.package.name)
                .toSorted(),
        });

        // read what each build links among the placed builds, in its span
        const read = new Map<
            Digest,
            {
                readonly reader: BuildReader;
                readonly required: readonly string[];
                readonly links: Readonly<Record<string, Digest>>;
                readonly installed: ReadonlyMap<string, string>;
            }
        >();
        const counted = { "destack.dependency.builds": placed.size };
        await store.scope.span("destack.dependency.read", counted, async () => {
            // open every placed build's reader with its file and output lists in one batched store query
            const readers = await store.readers([...placed.keys()], ["files", "outputs"]);
            const entries = await Promise.all(
                [...placed].map(async ([manifest, entry]) => {
                    // read the build's manifest, authored package.json and dependency links
                    const reader = present(readers.get(manifest), `build '${manifest}'`);
                    const authored =
                        entry.kind === "destack"
                            ? await BuildTree.#cachedAuthored(manifest, reader, treeCache.authored)
                            : undefined;
                    const required = BuildTree.#required(reader, entry, authored);
                    const resolved = required.flatMap((each) => {
                        const target = resolve(manifest, each);

                        return target !== undefined && target !== manifest && placed.has(target)
                            ? [[each, target] as const]
                            : [];
                    });
                    const links = Object.fromEntries(resolved);

                    // find the npm packages a workspace member links from the workspace's install
                    const isMember =
                        authored !== undefined &&
                        installation?.members.has(entry.package.name) === true;
                    const installed =
                        installation === undefined || !isMember
                            ? new Map<string, string>()
                            : await BuildTree.#installed(
                                  installation,
                                  entry.package.name,
                                  authored,
                                  links,
                              );

                    return [manifest, { reader, required, links, installed }] as const;
                }),
            );
            for (const [manifest, entry] of entries) {
                read.set(manifest, entry);
            }
        });

        // key each root by its build, every edge of its tree, and every installed package it links
        const visits = new Map<Digest, TreeVisit>();
        for (const [manifest, entry] of placed) {
            const { reader, required, links, installed } = present(read.get(manifest), manifest);
            const edges = BuildTree.#edges(
                manifest,
                (each) => present(read.get(each), each).links,
                (each) => present(read.get(each), each).installed,
            );
            const base =
                edges.length === 0 ? manifest : `${manifest}+${await Digest.json(edges, crypto)}`;
            const root = join(directory, BuildTree.#rootName(base, scope));
            visits.set(manifest, {
                name: entry.package.name,
                entry,
                reader,
                root,
                required,
                links,
                installed,
            });
        }

        // place each root once, after its linked roots
        const placing = new Map<Digest, Promise<void>>();
        const place = (manifest: Digest, visiting: ReadonlySet<Digest>): Promise<void> => {
            // skip a root this chain links back to
            if (visiting.has(manifest)) {
                return Promise.resolve();
            }

            // join a root placing already
            const known = placing.get(manifest);
            if (known !== undefined) {
                return known;
            }

            // place the linked roots together
            const visit = present(visits.get(manifest), manifest);
            const inner = new Set([...visiting, manifest]);
            const linked = Promise.all(
                Object.values(visit.links).map((each) => place(each, inner)),
            );

            // then place the root once
            const named = { "destack.package.name": visit.name };
            const started = linked.then(() =>
                store.placeRoot(visit.root, async () => {
                    if (!(await files.exists(visit.root))) {
                        await store.scope.span("destack.dependency.root", named, () =>
                            BuildTree.#place(store, visit, visits, scope),
                        );
                    }
                }),
            );
            placing.set(manifest, started);

            return started;
        };
        await store.scope.span("destack.dependency.place", counted, async () => {
            // settle every root before refusing a failure
            const settled = await Promise.allSettled(
                [...visits.keys()].map((manifest) => place(manifest, new Set())),
            );
            const failed = settled.find((result) => result.status === "rejected");
            if (failed !== undefined) {
                throw failed.reason;
            }
        });

        // read the Destack builds' exports where each lies in its root
        const placedIn = (kind: DependencyRelease["kind"]): Record<string, string> =>
            Object.fromEntries(
                [...visits.values()]
                    .filter((visit) => visit.entry.kind === kind)
                    .map(
                        (visit) =>
                            [visit.name, join(visit.root, "node_modules", visit.name)] as const,
                    )
                    .toReversed(),
            );
        const tree = await BuildTree.read(placedIn("destack"), files, [], treeCache.packages);

        // take the npm packages first, as packages without builds
        const npm: Record<string, BuildTreePackage> = {};
        for (const [name, located] of Object.entries(placedIn("npm"))) {
            npm[name] = { directory: located, build: null };
        }

        // resolve the real roots once from the placed visits and any workspace-installed npm roots
        const realDirectory = await files.realPath(directory);
        const placedRoots = [...visits.values()].map((visit) =>
            join(realDirectory, relative(directory, visit.root)),
        );
        const installedRoots = await Promise.all(
            [...visits.values()]
                .flatMap((visit) => [...visit.installed.values()])
                .map(async (installed) =>
                    files.realPath(BuildTree.#rootOf(await files.realPath(installed))),
                ),
        );
        const roots = [...new Set([...placedRoots, ...installedRoots])].toSorted();

        return new BuildTree({ ...npm, ...tree.packages }, tree.#members, roots);
    }

    /** List the packages a build requires at run time, with an npm package's peers. */
    static #required(
        reader: BuildReader,
        entry: DependencyRelease,
        authored: schema.Infer<typeof AuthoredPackage> | undefined,
    ): string[] {
        // take an npm package's requirements and the peers its host output declares
        if (entry.kind === "npm" || authored === undefined) {
            const peers = Object.keys(reader.manifest.outputs[HOST_RUNTIME]?.peers ?? {});

            return [...new Set([...Object.keys(reader.manifest.requires), ...peers])];
        }
        // take a Destack build's required runtime dependencies, leaving optional ones such as a build
        //  extension's peers, and the engine packages it requires
        else {
            const declared = PackageJson.runtimeDependencies(authored).filter(
                (name) => !PackageJson.isOptional(authored, name),
            );
            const required = Object.keys(reader.manifest.requires);

            return [...new Set([...declared, ...required])];
        }
    }

    /** Read the package.json a Destack build was authored with, cached by manifest digest. */
    static #cachedAuthored(
        manifest: Digest,
        reader: BuildReader,
        cache: Map<Digest, Promise<schema.Infer<typeof AuthoredPackage>>>,
    ): Promise<schema.Infer<typeof AuthoredPackage>> {
        // reuse the authored manifest already read for this immutable build
        let loading = cache.get(manifest);
        if (loading === undefined) {
            loading = BuildTree.#authored(reader).catch((error: unknown) => {
                cache.delete(manifest);
                throw error;
            });
            cache.set(manifest, loading);
        }

        return loading;
    }

    /** Read the package.json a Destack build was authored with. */
    static async #authored(reader: BuildReader): Promise<schema.Infer<typeof AuthoredPackage>> {
        return AuthoredPackage.parse(
            JSON.parse(new TextDecoder().decode(await reader.load("package.json"))),
        );
    }

    /** List every edge of a build's tree, to builds and installed packages, as sorted triples. */
    static #edges(
        root: Digest,
        links: (build: Digest) => Readonly<Record<string, Digest>>,
        installed: (build: Digest) => ReadonlyMap<string, string>,
    ): string[] {
        // walk the links once each from the root, with each build's installed packages
        const edges: string[] = [];
        const seen = new Set<Digest>([root]);
        const pending = [root];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            for (const [name, path] of installed(next)) {
                edges.push(`${next} ${name} ${path}`);
            }
            for (const [name, target] of Object.entries(links(next))) {
                edges.push(`${next} ${name} ${target}`);
                if (!seen.has(target)) {
                    seen.add(target);
                    pending.push(target);
                }
            }
        }

        return edges.toSorted();
    }

    /** Write one build into its root: its files, its links, and its package.json. */
    static async #place(
        store: LocalBuildStore,
        visit: TreeVisit,
        visits: ReadonlyMap<Digest, TreeVisit>,
        scope: TreeScope,
    ): Promise<void> {
        // stage the build in this process's temporary directory
        const { files } = store.environment;
        const { name, entry, reader, root } = visit;
        const staged = await store.makeTemporaryDirectory("tree-");
        const target = join(staged, "node_modules", name);
        for (const [each, manifest] of Object.entries(visit.links)) {
            const linked = join(present(visits.get(manifest), manifest).root, "node_modules", each);
            await BuildTree.#symlink(
                linked,
                join(staged, "node_modules", each),
                { staged, root },
                files,
            );
        }

        // place an npm package's output for the runtime
        if (entry.kind === "npm") {
            const runtime = scope.kind === "run" ? scope.runtime : HOST_RUNTIME;
            const output = await reader.output(runtime);
            for (const [peer, declared] of Object.entries(output.peers)) {
                if (!declared.isOptional && visit.links[peer] === undefined) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `peer '${peer}' of '${name}' is invalid: missing in its dependent`,
                    );
                }
            }
            const prefix = `${output.directory}/`;
            await BuildTree.#placeOutput(
                store,
                (await BuildTree.#placed(reader, scope)).filter((file) =>
                    file.path.startsWith(prefix),
                ),
                (path) => join(target, path.slice(prefix.length)),
            );
            // write a converted output's package.json
            const exports = Object.fromEntries(
                Object.entries(output.exports).map(([subpath, module]) => [
                    subpath,
                    `./${module.path.slice(prefix.length)}`,
                ]),
            );
            await files.mkdir(target, { recursive: true });
            if (!(await files.exists(join(target, "package.json")))) {
                await files.writeTextFile(
                    join(target, "package.json"),
                    JSON.stringify({ name, type: "module", exports }),
                );
            }
        }
        // place a Destack build's files
        else {
            await BuildTree.#placeFiles(store, reader, scope, target);
            await files.writeFile(join(target, MANIFEST_PATH), reader.bytes);
            const authored = await BuildTree.#authored(reader);
            for (const [each, path] of visit.installed) {
                await BuildTree.#symlink(
                    path,
                    join(target, "node_modules", each),
                    { staged, root },
                    files,
                );
            }

            // export the outputs the tree places
            const placed = Object.entries(reader.manifest.outputs).filter(
                ([, output]) => scope.kind === "compile" || output.runtime === scope.runtime,
            );
            const outputs = await Promise.all(placed.map(([each]) => reader.output(each)));
            const exports = BuildTree.#exportsOf(outputs, authored.exports);

            // write the release's version and package, which the build's content leaves out
            const released = BuildManifest.package(reader.manifest);
            await files.writeTextFile(
                join(target, "package.json"),
                JSON.stringify({ ...authored, version: released.version, type: "module", exports }),
            );
            await files.writeFile(
                join(target, PackageModule.path),
                await reader.load(PackageModule.path),
            );
        }

        // move it into place
        await BuildTree.#move(staged, root, files);
    }

    /** Place a Destack build's files: all of them to compile, those a run loads to run. */
    static async #placeFiles(
        store: LocalBuildStore,
        reader: BuildReader,
        scope: TreeScope,
        target: string,
    ): Promise<void> {
        // clone the store's pooled copy of a compiled build
        const { files } = store.environment;
        if (scope.kind === "compile") {
            await files.mkdir(dirname(target), { recursive: true });
            await files.copy(await store.pool(reader), target);
        }
        // place the files a run loads, without those the tree writes itself
        else {
            const built = await BuildTree.#placed(reader, scope);
            const written = new Set(["package.json", PackageModule.path]);
            await BuildTree.#placeOutput(
                store,
                built.filter((file) => !written.has(file.path)),
                (path) => join(target, path),
            );
        }
    }

    /** Place a build's output files, counting the copies in one span. */
    static async #placeOutput(
        store: LocalBuildStore,
        built: readonly PackageFile[],
        destination: (path: string) => string,
    ): Promise<void> {
        const counts = { "destack.build.place.copy.count": built.length };
        await store.scope.span("destack.build.place", counts, () =>
            store.place(
                built.map((file) => ({ file, destination: destination(file.path) })),
                "link",
            ),
        );
    }

    /** Find the npm packages a member declares as the workspace installed them. */
    static async #installed(
        installation: WorkspaceInstall,
        owner: string,
        authored: schema.Infer<typeof AuthoredPackage>,
        links: Readonly<Record<string, Digest>>,
    ): Promise<Map<string, string>> {
        // find each runtime dependency the tree does not place, in parallel
        const found = await Promise.all(
            PackageJson.runtimeDependencies(authored).map(async (name) => {
                // skip placed builds and workspace dependencies
                const version =
                    authored.dependencies?.[name] ??
                    authored.optionalDependencies?.[name] ??
                    authored.peerDependencies?.[name];
                const isPlaced = links[name] !== undefined;
                if (isPlaced || version === undefined || version.startsWith("workspace:")) {
                    return undefined;
                }
                const placed = await installation.find(
                    owner,
                    name,
                    { name, version },
                    !PackageJson.isOptional(authored, name),
                );

                return placed === undefined ? undefined : ([name, placed] as const);
            }),
        );

        return new Map(found.filter((entry) => entry !== undefined));
    }

    /** Read a workspace's npm installation once per lockfile stamp and engine mapping. */
    static async #cachedInstallation(
        workspace: string,
        engine: Readonly<Record<string, string>>,
        files: FileSystem,
        cache: Map<string, Promise<WorkspaceInstall>>,
    ): Promise<WorkspaceInstall> {
        // key by the lockfile's stamp so a workspace install in a long-lived host invalidates the cache
        const stat = await files.stat(join(workspace, "bun.lock")).catch(FileSystemError.absent);
        const stamp = stat === undefined ? "" : `${stat.modifiedAt}:${stat.size}`;
        const entries = Object.entries(engine).toSorted(([left], [right]) =>
            left.localeCompare(right),
        );
        const key = `${workspace}\0${stamp}\0${JSON.stringify(entries)}`;
        let loading = cache.get(key);
        if (loading === undefined) {
            loading = BuildTree.#installation(workspace, engine, files).catch((error: unknown) => {
                cache.delete(key);
                throw error;
            });
            cache.set(key, loading);
        }

        return await loading;
    }

    /** Read how a workspace installs npm packages: by its members' links, else in its Bun store. */
    static async #installation(
        workspace: string,
        engine: Readonly<Record<string, string>>,
        files: FileSystem,
    ): Promise<WorkspaceInstall> {
        // read the members of the workspace the lockfile belongs to, none outside a lockfile
        const located = await BuildTree.#workspace(workspace, files);
        const lockfile = await BunLockfile.read(located, files);
        const members = lockfile === undefined ? {} : lockfile.workspaces;
        const installed = join(located, "node_modules", ".bun");
        const listed = (await files.exists(installed)) ? await files.readDirectory(installed) : [];
        const entries = listed.map((entry) => entry.name);
        const sources = new Map(
            Object.entries(members).flatMap(([path, member]) =>
                member.name === undefined ? [] : [[member.name, join(located, path)] as const],
            ),
        );
        for (const [name, source] of Object.entries(engine)) {
            sources.set(name, source);
        }

        // find a package as its owner's source installs it, else as the store has the release
        const resolved = new Map<string, Promise<string | undefined>>();

        return {
            members: new Set(sources.keys()),
            find: (owner, name, release, isRequired) => {
                // cache each owner-package lookup for this workspace installation
                const key = `${owner}\0${name}\0${release.version}\0${isRequired}`;
                let lookup = resolved.get(key);
                if (lookup === undefined) {
                    lookup = (async () =>
                        (await BuildTree.#linked(sources.get(owner), name, files)) ??
                        BuildTree.#installedIf(installed, entries, release, isRequired))();
                    resolved.set(key, lookup);
                }

                return lookup;
            },
        };
    }

    /** Move a staged directory into place, leaving the one a concurrent writer moved in first. */
    static async #move(staged: string, root: string, files: FileSystem): Promise<void> {
        // create the root's parent, then move the staged directory in
        await files.mkdir(dirname(root), { recursive: true });
        await files.rename(staged, root).catch(async (error: unknown) => {
            if (!(await files.exists(root))) {
                throw error;
            }
            await files.remove(staged, { recursive: true });
        });
    }

    /** Link a staged path to a sibling tree relatively, so trees move whole, else absolutely. */
    static async #symlink(
        target: string,
        link: string,
        tree: { readonly staged: string; readonly root: string },
        files: FileSystem,
    ): Promise<void> {
        // point the link from its place in the moved tree when the target lies beside the tree
        const moved = join(tree.root, relative(tree.staged, link));
        const isSibling = relative(dirname(tree.root), target).split(sep)[0] !== "..";
        await files.mkdir(dirname(link), { recursive: true });
        await files.symlink(isSibling ? relative(dirname(moved), target) : target, link);
    }

    /** List a build's files a tree places: what a compile reads, else what a run runs. */
    static async #placed(reader: BuildReader, scope: TreeScope): Promise<readonly PackageFile[]> {
        // place a compile's sources and every output's modules
        if (scope.kind === "compile") {
            const outputs = Object.entries(reader.manifest.outputs);
            const directories = outputs.map(([, output]) => `${output.directory}/`);
            const sources = (await reader.references()).filter(
                (file) => !directories.some((directory) => file.path.startsWith(directory)),
            );
            const loaded = await Promise.all(outputs.map(([name]) => reader.loaded(name)));
            const placed = [...sources, ...loaded.flat()];

            return [...new Map(placed.map((file) => [file.path, file])).values()];
        }
        // place the output a running tree runs, refusing a build without one
        else {
            present(
                Object.values(reader.manifest.outputs).find(
                    (output) => output.runtime === scope.runtime,
                ),
                `the ${scope.runtime} output of ${reader.manifest.package.name}`,
            );

            return await reader.runFiles([scope.runtime]);
        }
    }

    /** Read the build a tree root holds by its name, absent for a name of no root. */
    static manifestOf(name: string): Digest | undefined {
        const [manifest] = name.split(/[+.]/u);
        const parsed = Digest.safeParse(manifest);

        return parsed.success ? parsed.data : undefined;
    }

    /** Name a tree root. */
    static #rootName(base: string, scope: TreeScope): string {
        const named = `${base}.v${String(TREE_CACHE_KEY)}`;

        return scope.kind === "compile" ? named : `${named}.${scope.runtime}`;
    }

    /** Stamp what a directory's workspace installs: its lockfile and its Bun store's packages. */
    static async stamp(
        directory: string,
        files: FileSystem,
        crypto: Environment["crypto"],
    ): Promise<Digest> {
        // read the lockfile and list the store's package directories, either absent before an install
        const located = await BuildTree.#workspace(directory, files);
        const lockfile = join(located, "bun.lock");
        const locked = (await files.exists(lockfile)) ? await files.readTextFile(lockfile) : null;
        const installed = join(located, "node_modules", ".bun");
        const listed = (await files.exists(installed)) ? await files.readDirectory(installed) : [];
        const entries = listed.map((entry) => entry.name).toSorted();

        return await Digest.json({ workspace: located, locked, entries }, crypto);
    }

    /** Report whether every root the tree places still stands, which a store prune removes. */
    async isPlaced(files: FileSystem): Promise<boolean> {
        const placed = await Promise.all(
            Object.values(this.directories).map((each) => files.exists(each)),
        );

        return placed.every(Boolean);
    }

    /** Locate a directory's workspace where its lockfile really is, past a linked lockfile. */
    static async #workspace(directory: string, files: FileSystem): Promise<string> {
        const located = await locateWorkspace(directory, files);
        const lockfile = join(located, "bun.lock");

        return (await files.exists(lockfile)) ? dirname(await files.realPath(lockfile)) : located;
    }

    /** Read the catalogs of each Destack build in the tree. */
    async catalogs(files: FileSystem): Promise<Catalog[]> {
        // read each build's catalog files, compiled as its build wrote them
        const builds = [...this.ids].map(async ([name, id]) => {
            const directory = present(this.directories[name], `the directory of '${name}'`);
            const compiled = await compileCatalogs(directory, id, files);

            return [...compiled.values()].map((bytes) =>
                Catalog.parse(JSON.parse(new TextDecoder().decode(bytes))),
            );
        });

        return (await Promise.all(builds)).flat();
    }

    /** Read the npm modules each Destack build imports on a runtime, by the build's directory. */
    async npmImports(
        runtime: Runtime,
        environment: Pick<Environment<"files">, "files" | "crypto">,
    ): Promise<ReadonlyMap<string, readonly string[]>> {
        // read each build's exports, whose imports its compile recorded
        const { files, crypto } = environment;
        const fileCache = new BuildFileCache();
        const read = Object.values(this.builds).map(async (directory) => {
            // open the build where the tree places it
            const reader = await BuildReader.openDirectory(directory, files, crypto, fileCache);
            const exports = Object.values(await reader.exports(runtime));

            // list its imports of npm packages
            const imported = new Set(exports.flatMap((entry) => entry.imports));
            const npm = [...imported].filter((each) => !this.ids.has(DependencyName.of(each)));

            return [directory, npm.toSorted()] as const;
        });

        return new Map(await Promise.all(read));
    }

    /** Link every package of the tree into a node_modules directory, as an output resolves them. */
    async link(directory: string, files: FileSystem): Promise<void> {
        // create the directory, empty for a tree of builtins alone, then link each package
        await files.mkdir(directory, { recursive: true });
        for (const [name, target] of Object.entries(this.directories)) {
            const link = join(directory, name);
            await files.mkdir(dirname(link), { recursive: true });
            await files.symlink(target, link);
        }
    }

    /** The directory of each Destack dependency's build, by package name. */
    get builds(): Readonly<Record<string, string>> {
        return Object.fromEntries(
            Object.entries(this.directories).filter(([name]) => this.ids.has(name)),
        );
    }

    /** Read the tree of materialized dependency directories, by dependency name. */
    static async read(
        directories: Readonly<Record<string, string>>,
        files: FileSystem,
        members: readonly string[] = [],
        cache?: Map<string, Promise<BuildTreePackage>>,
    ): Promise<BuildTree> {
        // read each Destack package's id, exports and internal exports, an npm package having none
        const readDirectory = (directory: string): Promise<BuildTreePackage> => {
            // reuse an immutable directory already read in this cache
            const existing = cache?.get(directory);
            if (existing !== undefined) {
                return existing;
            }

            // read and cache the directory, clearing the entry if reading fails
            const loading = (async (): Promise<BuildTreePackage> => {
                const definition = join(directory, DEFINITION_FILE);
                const build = (await files.exists(definition))
                    ? await BuildTree.#build(directory, definition, files)
                    : null;

                return { directory, build };
            })().catch((error: unknown) => {
                cache?.delete(directory);
                throw error;
            });
            cache?.set(directory, loading);

            return loading;
        };
        const entries = await Promise.all(
            Object.entries(directories).map(
                async ([name, directory]) => [name, await readDirectory(directory)] as const,
            ),
        );

        return BuildTree.of(Object.fromEntries(entries), members);
    }

    /** Read a Destack package's id, role, exports and internal subpaths from its directory. */
    static async #build(
        directory: string,
        definition: string,
        files: FileSystem,
    ): Promise<NonNullable<BuildTreePackage["build"]>> {
        // read its package.json's exports and its definition's id and internal subpaths
        const packageJson = MaterializedPackage.parse(
            JSON.parse(await files.readTextFile(join(directory, "package.json"))),
        );
        const read = PackageDefinition.read(await files.readTextFile(definition), definition);
        const settings = Object.entries(read.exports ?? {});

        return {
            id: read.id,
            role: read.role,
            exports: packageJson.exports,
            runtimes: Object.fromEntries(
                Object.keys(packageJson.exports)
                    .filter((subpath) => PackageDefinition.isDeclared(read, subpath))
                    .map((subpath) => [subpath, PackageDefinition.runtimes(read, subpath)]),
            ),
            internal: settings.flatMap(([subpath, each]) =>
                each.internal === true ? [subpath] : [],
            ),
        };
    }

    /** Open a tree from its packages and roots as a store records them. */
    static of(
        packages: Readonly<Record<string, BuildTreePackage>>,
        members: readonly string[] = [],
        roots?: readonly string[],
    ): BuildTree {
        return new BuildTree(packages, new Set(members), roots);
    }

    /** List the real roots a tree's packages link to, each once. */
    roots(files: FileSystem): Promise<readonly string[]> {
        // resolve and cache the immutable tree's roots once
        this.#roots ??= this.#resolveRoots(files).catch((error: unknown) => {
            this.#roots = undefined;
            throw error;
        });

        return this.#roots;
    }

    /** Resolve the real roots a tree's packages link to from disk. */
    async #resolveRoots(files: FileSystem): Promise<readonly string[]> {
        // start at each package's root
        const pending = await Promise.all(
            Object.values(this.directories).map((directory) =>
                files.realPath(BuildTree.#rootOf(directory)),
            ),
        );

        return await BuildTree.#follow(pending, files);
    }

    /** Follow roots' linked packages to their roots in parallel waves, visiting each root once. */
    static async #follow(pending: string[], files: FileSystem): Promise<readonly string[]> {
        // expand one wave of unvisited roots at a time until no new linked roots remain
        const roots = new Set<string>();
        let frontier = [...new Set(pending)];
        while (frontier.length > 0) {
            // mark this wave visited and inspect every root in parallel
            const wave = frontier.filter((root) => !roots.has(root));
            if (wave.length === 0) {
                break;
            }
            for (const root of wave) {
                roots.add(root);
            }
            const linked = (
                await Promise.all(wave.map((root) => BuildTree.#rootLinks(root, files)))
            ).flat();
            const next = await Promise.all(
                [...new Set(linked)].map(async (path) =>
                    files.realPath(BuildTree.#rootOf(await files.realPath(path))),
                ),
            );
            frontier = next.filter((root) => !roots.has(root));
        }

        return [...roots].toSorted();
    }

    /** List every linked package path below a root's node_modules and its placed packages. */
    static async #rootLinks(root: string, files: FileSystem): Promise<string[]> {
        // read the root's node_modules once for both placed directories and symlinks
        const modules = join(root, "node_modules");
        const { placed, linked } = await BuildTree.#scanModules(modules, files);
        const nested = await Promise.all(
            placed.map((path) => BuildTree.#linkedPackages(join(path, "node_modules"), files)),
        );

        return [...linked, ...nested.flat()];
    }

    /** Scan a node_modules directory once for placed package directories and symlinks. */
    static async #scanModules(
        directory: string,
        files: FileSystem,
    ): Promise<{ readonly placed: string[]; readonly linked: string[] }> {
        // classify direct entries into placed directories, symlinks, and scoped directories
        const entries = await files.readDirectory(directory).catch(FileSystemError.absent);
        const placed: string[] = [];
        const linked: string[] = [];
        const scopes: string[] = [];
        for (const entry of entries ?? []) {
            const path = join(directory, entry.name);
            if (entry.kind === "symlink") {
                linked.push(path);
            } else if (entry.kind === "directory" && entry.name.startsWith("@")) {
                scopes.push(path);
            } else if (entry.kind === "directory" && !entry.name.startsWith(".")) {
                placed.push(path);
            }
        }
        if (scopes.length > 0) {
            const inner = await Promise.all(
                scopes.map((scope) => BuildTree.#scanModules(scope, files)),
            );
            for (const each of inner) {
                placed.push(...each.placed);
                linked.push(...each.linked);
            }
        }

        return { placed, linked };
    }

    /** Find the root of a package placed below its node_modules directory. */
    static #rootOf(directory: string): string {
        return directory.slice(0, directory.lastIndexOf(`${sep}node_modules${sep}`));
    }

    /** List the linked package directories below a node_modules directory, scoped ones included. */
    static async #linkedPackages(directory: string, files: FileSystem): Promise<string[]> {
        // read the directory's links, and the links inside each scope
        const entries = await files.readDirectory(directory).catch(FileSystemError.absent);
        const linked: string[] = [];
        const scopes: string[] = [];
        for (const entry of entries ?? []) {
            const path = join(directory, entry.name);
            if (entry.kind === "symlink") {
                linked.push(path);
            } else if (entry.kind === "directory" && entry.name.startsWith("@")) {
                scopes.push(path);
            }
        }
        if (scopes.length > 0) {
            const inner = await Promise.all(
                scopes.map((scope) => BuildTree.#linkedPackages(scope, files)),
            );
            linked.push(...inner.flat());
        }

        return linked;
    }

    /** Refuse a package's own import of an internal export from outside its workspace. */
    refuseInternal(specifier: string): void {
        // find the package by its name, and the subpath past it
        const name = DependencyName.of(specifier);
        const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;
        const internal = this.packages[name]?.build?.internal ?? [];
        if (!this.#members.has(name) && internal.includes(subpath)) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependency '${specifier}' is invalid: internal to the platform`,
            );
        }
    }

    /** Read the runtimes of a Destack dependency's export, none for other packages. */
    runtimes(
        specifier: string,
        entrypoints: Readonly<Record<string, readonly Runtime[]>>,
    ): readonly Runtime[] | undefined {
        // find the package by its name, and the subpath past it
        const name = DependencyName.of(specifier);
        const runtimes = this.packages[name]?.build?.runtimes;
        if (runtimes === undefined) {
            return undefined;
        }
        const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;

        // refuse a subpath the package does not export or emit
        const declared = runtimes[subpath] ?? entrypoints[subpath];
        if (declared === undefined) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `subpath '${subpath}' is invalid: missing export in '${name}'`,
            );
        }

        return declared;
    }

    /** Find the export a specifier names among the Destack dependencies, by its runtime modules. */
    export(specifier: string): Readonly<Partial<Record<Runtime, string>>> | undefined {
        // find the package by its name, and the subpath past it
        const name = DependencyName.of(specifier);
        const exports = this.packages[name]?.build?.exports;
        if (exports === undefined) {
            return undefined;
        }
        const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;

        // refuse a subpath the package does not export
        const conditions = exports[subpath];
        if (conditions === undefined) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `subpath '${subpath}' is invalid: missing export in '${name}'`,
            );
        }

        // answer each runtime's module of the subpath, none for a subpath of types alone
        const directory = BuildTree.#directory(this.directories, name);
        const modules: Partial<Record<Runtime, string>> = {};
        for (const runtime of Runtime.options) {
            const module = conditions[runtime];
            if (module !== undefined) {
                modules[runtime] = join(directory, module);
            }
        }

        return modules;
    }

    /** Map each export to its authored source's types and each output runtime's module. */
    static #exportsOf(
        outputs: readonly PackageOutput[],
        authored: schema.Infer<typeof AuthoredPackage>["exports"],
    ): schema.Infer<typeof MaterializedExports> {
        // type each export by its authored source, or the declarations a types-only export names
        const exports: Record<string, Record<string, string>> = {};
        for (const [subpath, source] of Object.entries(authored)) {
            exports[subpath] = { types: typeof source === "string" ? source : source.types };
        }

        // add each output's subpath modules under its runtime's conditions, the browser's last
        const ordered = outputs.toSorted(
            (left, right) =>
                Number(left.runtime === "browser") - Number(right.runtime === "browser"),
        );
        for (const output of ordered) {
            const subpaths = Object.entries(output.exports).filter(([name]) =>
                name.startsWith("."),
            );
            for (const [subpath, module] of subpaths) {
                const conditions = (exports[subpath] ??= {});
                for (const condition of BuildTree.#conditions(output.runtime)) {
                    conditions[condition] = `./${module.path}`;
                }
            }
        }

        // resolve an export that is one file on every runtime, such as a stylesheet, under any condition
        for (const conditions of Object.values(exports)) {
            const targets = new Set(Object.values(conditions));
            const [target] = targets;
            if (targets.size === 1 && target !== undefined) {
                conditions["default"] = target;
            }
        }

        return exports;
    }

    /** List the conditions a runtime alone resolves, such as Bun's `bun` and `node`. */
    static #conditions(runtime: Runtime): string[] {
        const others = new Set(
            Runtime.options
                .filter((other) => other !== runtime)
                .flatMap((other) => runtimeConditions(other)),
        );

        return runtimeConditions(runtime).filter(
            (condition) => condition === runtime || !others.has(condition),
        );
    }

    /** Read the npm package an installed source links under a name, as its install resolved it. */
    static async #linked(
        source: string | undefined,
        name: string,
        files: FileSystem,
    ): Promise<string | undefined> {
        // read nothing for an owner outside the workspace's sources
        if (source === undefined) {
            return undefined;
        }

        // look below the source, then beside it where an installation hoists its packages
        const beside = source.lastIndexOf(`${sep}${NODE_MODULES}${sep}`);
        const places = [
            join(source, NODE_MODULES, name),
            ...(beside < 0 ? [] : [join(source.slice(0, beside), NODE_MODULES, name)]),
        ];
        for (const place of places) {
            const real = await files.realPath(place).catch(FileSystemError.absent);
            if (real !== undefined) {
                return real;
            }
        }

        return undefined;
    }

    /** Find an npm release among a Bun store's entries, failing for an absent required one. */
    static #installedIf(
        installed: string,
        listed: readonly string[],
        release: { readonly name: string; readonly version: string },
        isRequired: boolean,
    ): string | undefined {
        // match the release's store entry, which Bun suffixes with a hash of its peers
        const { name, version } = release;
        const entry = `${name.replace("/", "+")}@${version}`;
        const entries = listed.filter((each) => each === entry || each.startsWith(`${entry}+`));
        const [only, ...others] = entries;
        if (only === undefined && !isRequired) {
            return undefined;
        } else if (only === undefined) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `npm package '${name}@${version}' is invalid: not installed`,
            );
        } else if (others.length > 0) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `npm package is invalid: installed with several peer sets '${entries.join(", ")}'`,
            );
        }

        return join(installed, only, "node_modules", name);
    }

    /** Read a dependency's directory, which the tree's exports always have. */
    static #directory(directories: Readonly<Record<string, string>>, name: string): string {
        const directory = directories[name];
        if (directory === undefined) {
            throw BuildError.of(
                "INVARIANT_BROKEN",
                `the dependency tree has no directory for '${name}'`,
            );
        }

        return directory;
    }
}
