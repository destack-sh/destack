import { BunLockfile } from "@destack/package/bun";
import { join } from "node:path";
import { type Environment, type FileSystem, Once } from "@destack/environment";
import {
    type DependencyRelease,
    type NpmRelease,
    PackageJson,
    RuntimeRequirements,
    SideEffects,
} from "@destack/package";
import { PackageFile } from "@destack/package/file";
import { Resolver } from "@destack/package/resolver";
import {
    BuildListCache,
    BuildReader,
    BuildWriter,
    type PackageOutput,
} from "@destack/package/manifest";
import { HOST_RUNTIME, Runtime } from "@destack/package/runtime";
import type { BuildMode } from "@destack/package/build";
import { NpmConversion } from "../compile/conversion.ts";
import { Digest, found, nth, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { readLockedReleases, readLockfileMaybe } from "../source/index.ts";
import type { BuildStore } from "../store/index.ts";

/** The Destack version this toolchain builds with: its own release's. */
const DESTACK_VERSION = import.meta.destack.package.version;

/** The files read at once, 64: well under macOS's default limit of 256 open files. */
const CONCURRENT_READS = 64;

/** A TypeScript declaration file, which no runtime loads. */
const DECLARATION_PATTERN = /\.d\.[cm]?ts$/u;

/** The package.json fields an npm copy reads: its release, its requirements and side effects. */
const Manifest = RuntimeRequirements.extend({
    name: schema.string().min(1),
    version: schema.string().min(1),
    sideEffects: SideEffects.default(true),
});

/** An npm dependency, taken by its copy's build. */
export type NpmDependency = Extract<DependencyRelease, { readonly kind: "npm" }>;

/** The npm packages a lockfile locks, each opened and stored once. */
export class NpmInstallation {
    /** The npm releases the lockfile locks, by `name@version`. */
    readonly locked: Readonly<Record<string, NpmRelease>>;
    /** The store of the copies' builds. */
    readonly #store: BuildStore;
    /** The identity of the conversion building the copies, which keys their builds. */
    readonly conversion: Digest;
    /** The files the installed copies are read from, and the crypto keying their builds. */
    readonly #environment: Environment<"files">;
    /** The copies opened so far, by their directory in Bun's store. */
    readonly #opened = new Map<string, NpmCopy>();
    /** In-flight opens by directory, deduplicated across concurrent callers. */
    readonly #inFlight = new Map<string, Promise<NpmCopy>>();
    /** Active dependency waits by directory, to detect cycles across concurrent opens. */
    readonly #waiting = new Map<string, Set<string>>();
    /** Parsed package.json manifests cached by directory. */
    readonly #manifests = new Map<string, Promise<schema.Infer<typeof Manifest>>>();
    /** Resolved real dependency directories cached by importer directory and package name. */
    readonly #resolved = new Map<string, Promise<string | undefined>>();
    /** The copies stored so far, by directory and build mode. */
    readonly #stored = new Map<string, Promise<NpmDependency>>();
    /** The releases each linked checkout locks, by its lockfile's directory. */
    readonly #linked = new Map<string, Promise<Readonly<Record<string, NpmRelease>>>>();
    /** The resolver finding installed dependencies by package name. */
    readonly #resolver: Resolver;
    /** Schedule a conversion on the machine's cores. */
    readonly #schedule: <Result>(work: () => Promise<Result>) => Promise<Result>;

    /** Store the locked releases, and the store and conversion the copies build with. */
    constructor(
        locked: Readonly<Record<string, NpmRelease>>,
        store: BuildStore,
        conversion: Digest,
        schedule: <Result>(work: () => Promise<Result>) => Promise<Result>,
        environment: Environment<"files">,
    ) {
        // store the locked releases, the store, the conversion and its scheduler
        this.locked = locked;
        this.#store = store;
        this.conversion = conversion;
        this.#schedule = schedule;
        this.#environment = environment;
        this.#resolver = new Resolver(environment.files, {
            source: import.meta.destack.package.version,
        });
    }

    /** Read the releases the lockfile above a linked package locks. */
    async #lockedAbove(directory: string): Promise<Readonly<Record<string, NpmRelease>>> {
        // read each linked checkout's lockfile once
        const { files } = this.#environment;
        const root = await BunLockfile.locate(directory, files);
        if (root === undefined) {
            return {};
        }
        const known = this.#linked.get(root);
        if (known !== undefined) {
            return await known;
        }
        const reading = readLockfileMaybe(root, files).then((lockfile) =>
            lockfile === undefined ? {} : readLockedReleases(lockfile),
        );
        this.#linked.set(root, reading);

        return await reading;
    }

    /** Read and parse a directory's package.json once. */
    #manifest(directory: string): Promise<schema.Infer<typeof Manifest>> {
        let reading = this.#manifests.get(directory);
        if (reading === undefined) {
            reading = this.#environment.files
                .readTextFile(join(directory, "package.json"))
                .then((text) => Manifest.parse(JSON.parse(text)))
                .catch((error: unknown) => {
                    this.#manifests.delete(directory);
                    throw error;
                });
            this.#manifests.set(directory, reading);
        }

        return reading;
    }

    /** Resolve a dependency's real directory from an importer once. */
    #resolve(directory: string, name: string): Promise<string | undefined> {
        // reuse a cached resolution for this importer and specifier
        const key = `${directory}\0${name}`;
        let resolving = this.#resolved.get(key);
        if (resolving === undefined) {
            resolving = (async () => {
                const installed = await this.#resolver.directory(name, directory);

                return installed === undefined
                    ? undefined
                    : await this.#environment.files.realPath(installed);
            })().catch((error: unknown) => {
                this.#resolved.delete(key);
                throw error;
            });
            this.#resolved.set(key, resolving);
        }

        return resolving;
    }

    /** Open the npm package installed in a directory and every package it requires, once each. */
    open(directory: string): Promise<NpmCopy> {
        return this.#open(directory, new Set());
    }

    /** Open an installed package and the packages it requires, refusing a cycle through them. */
    async #open(directory: string, visiting: ReadonlySet<string>): Promise<NpmCopy> {
        // take an opened copy, refusing a cycle
        const known = this.#opened.get(directory);
        if (known !== undefined) {
            return known;
        }
        if (visiting.has(directory)) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `npm dependency '${directory}' is invalid: part of a dependency cycle`,
            );
        }

        // share an in-flight open for this directory across concurrent callers, refusing a cycle through it
        const existing = this.#inFlight.get(directory);
        if (existing !== undefined) {
            if (this.#waitsOn(directory, visiting)) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `npm dependency '${directory}' is invalid: part of a dependency cycle`,
                );
            }

            return await existing;
        }
        const opening = this.#load(directory, visiting).finally(() => {
            this.#inFlight.delete(directory);
            this.#waiting.delete(directory);
        });
        this.#inFlight.set(directory, opening);

        return await opening;
    }

    /** Report whether an in-flight open transitively waits on any directory in `targets`. */
    #waitsOn(start: string, targets: ReadonlySet<string>): boolean {
        if (targets.size === 0) {
            return false;
        }
        const seen = new Set<string>();
        const pending = [start];
        for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
            if (targets.has(current)) {
                return true;
            }
            if (seen.has(current)) {
                continue;
            }
            seen.add(current);
            const edges = this.#waiting.get(current);
            if (edges !== undefined) {
                for (const next of edges) {
                    pending.push(next);
                }
            }
        }

        return false;
    }

    /** Record an edge from an importer to a dependency while it opens. */
    #trackWait(from: string, to: string): void {
        let edges = this.#waiting.get(from);
        if (edges === undefined) {
            edges = new Set();
            this.#waiting.set(from, edges);
        }
        edges.add(to);
    }

    /** Load an installed package and its dependencies into an NpmCopy. */
    async #load(directory: string, visiting: ReadonlySet<string>): Promise<NpmCopy> {
        // lock the release by its installed name and version
        const manifest = await this.#manifest(directory);
        const key = `${manifest.name}@${manifest.version}`;
        const release = this.locked[key] ?? (await this.#lockedAbove(directory))[key];
        if (release === undefined) {
            throw BuildError.of("LOCKFILE_INVALID", `lockfile is invalid: missing '${key}'`);
        }

        // open each installed package it requires in parallel
        const dependencies = new Map<string, NpmCopy>();
        const required = Object.keys({
            ...manifest.dependencies,
            ...manifest.optionalDependencies,
        })
            .filter((name) => !name.startsWith("@types/"))
            .toSorted();
        const next = new Set([...visiting, directory]);
        const resolvedRequired = await Promise.all(
            required.map(async (name) => {
                // resolve the installed directory, skipping absent optionals and refusing missing ones
                const real = await this.#resolve(directory, name);
                if (real === undefined && manifest.optionalDependencies?.[name] !== undefined) {
                    return undefined;
                } else if (real === undefined) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `dependency '${name}' of '${key}' is invalid: missing`,
                    );
                }

                // record the dependency wait and open the installed package
                this.#trackWait(directory, real);

                return [name, await this.#open(real, next)] as const;
            }),
        );
        for (const entry of resolvedRequired) {
            if (entry !== undefined) {
                dependencies.set(entry[0], entry[1]);
            }
        }

        // open each required peer the install linked beside it, unless the peer leads back to it
        const requiredPeers = PackageJson.peers(manifest)
            .filter(
                (peer) =>
                    !PackageJson.isOptional(manifest, peer) &&
                    !peer.startsWith("@types/") &&
                    !dependencies.has(peer),
            )
            .toSorted();
        const resolvedPeers = await Promise.all(
            requiredPeers.map(async (peer) => {
                const real = await this.#resolve(directory, peer);
                if (real !== undefined && !(await this.#requires(real, directory))) {
                    this.#trackWait(directory, real);

                    return [peer, await this.#open(real, next)] as const;
                }

                return undefined;
            }),
        );
        for (const entry of resolvedPeers) {
            if (entry !== undefined) {
                dependencies.set(entry[0], entry[1]);
            }
        }
        const npmPackage = new NpmCopy(
            release,
            directory,
            dependencies,
            manifest,
            manifest.sideEffects,
            this.#environment,
        );
        this.#opened.set(directory, npmPackage);

        return npmPackage;
    }

    /** Report whether an installed package requires another, directly or transitively. */
    async #requires(from: string, target: string): Promise<boolean> {
        // walk the installed packages each one requires, each once
        const seen = new Set<string>();
        const pending = [from];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            // stop at the target, else read the next copy's requirements and peers once
            if (next === target) {
                return true;
            } else if (!seen.has(next)) {
                seen.add(next);
                const manifest = await this.#manifest(next);
                const required = [
                    ...Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies }),
                    ...PackageJson.peers(manifest),
                ];
                const resolved = await Promise.all(
                    required.map((name) => this.#resolve(next, name)),
                );
                for (const real of resolved) {
                    if (real !== undefined) {
                        pending.push(real);
                    }
                }
            }
        }

        return false;
    }

    /** Store a copy's build in a mode once, keyed by release, closure and mode. */
    store(npmPackage: NpmCopy, mode: BuildMode): Promise<NpmDependency> {
        // reuse an in-flight or completed store for this immutable npm copy and mode
        const cacheKey = `${npmPackage.directory}\0${mode}`;
        const existing = this.#stored.get(cacheKey);
        if (existing !== undefined) {
            return existing;
        }
        const storing = this.#storePackage(npmPackage, mode);
        this.#stored.set(cacheKey, storing);
        storing.catch(() => this.#stored.delete(cacheKey));

        return storing;
    }

    /** Store many copies' builds in one mode, preloading their cache entries in one query. */
    async storeMany(copies: readonly NpmCopy[], mode: BuildMode): Promise<NpmDependency[]> {
        // filter to copies not already stored in this installation
        const pending = copies.filter((copy) => !this.#stored.has(`${copy.directory}\0${mode}`));
        if (pending.length > 0) {
            // compute all cache keys in parallel and read their cache entries in one query
            const keys = await Promise.all(pending.map((copy) => this.#cacheKey(copy, mode)));
            const entries = await this.#store.cache.getMany(keys);
            for (let index = 0; index < pending.length; index++) {
                const copy = nth(pending, index);
                const slot = `${copy.directory}\0${mode}`;
                const entry = entries.get(nth(keys, index));
                if (entry?.kind === "build" && !this.#stored.has(slot)) {
                    const { package: released, integrity } = copy.release;
                    this.#stored.set(
                        slot,
                        Promise.resolve({
                            kind: "npm",
                            package: { ...released, integrity },
                            manifest: entry.manifest,
                        }),
                    );
                }
            }
        }

        return await Promise.all(copies.map((copy) => this.store(copy, mode)));
    }

    /** Compute the build cache key for an npm copy and mode. */
    #cacheKey(npmPackage: NpmCopy, mode: BuildMode): Promise<Digest> {
        const { package: released, integrity } = npmPackage.release;

        return Digest.json(
            {
                kind: "npm",
                conversion: this.conversion,
                mode,
                package: { ...released, integrity },
                closure: npmPackage
                    .closure()
                    .map((each) => `${each.release.package.name}@${each.release.package.version}`)
                    .toSorted(),
            },
            this.#environment.crypto,
        );
    }

    /** Compute the cache key and build or read a copy's stored build. */
    async #storePackage(npmPackage: NpmCopy, mode: BuildMode): Promise<NpmDependency> {
        // key the build by what decides its bytes
        const { package: released, integrity } = npmPackage.release;
        const key = await this.#cacheKey(npmPackage, mode);

        // take the stored build, else build it on the builds of the dependencies its modules import
        const { manifest } = await this.#store.cache.build(key, () =>
            this.#store.scope.span(
                "destack.npm.build",
                { "destack.npm.package": released.name },
                async () => {
                    const built = await npmPackage.build(
                        mode,
                        (each) => this.store(each, mode),
                        (work) => this.#schedule(work),
                    );

                    return await this.#store.put(built);
                },
            ),
        );

        return { kind: "npm", package: { ...released, integrity }, manifest };
    }
}

/** An npm package in the workspace's Bun store, built with an output per runtime. */
export class NpmCopy {
    /** The release the lockfile locks. */
    readonly release: NpmRelease;
    /** The installed copy in Bun's store. */
    readonly directory: string;
    /** The installed packages it requires and the peers its install linked, by import name. */
    readonly dependencies: ReadonlyMap<string, NpmCopy>;
    /** The dependencies, optional dependencies and peers its package.json declares. */
    readonly requirements: RuntimeRequirements;
    /** Which of its modules run code on import, as its package.json declares them. */
    readonly sideEffects: SideEffects;
    /** The files the installed copy is read from, and the crypto digesting its build. */
    readonly #environment: Environment<"files">;
    /** The copy's runtimes, read once. */
    readonly #runtimes = new Once<readonly Runtime[]>();

    /** Store an installed package's release, copy, dependencies and requirements. */
    constructor(
        release: NpmRelease,
        directory: string,
        dependencies: ReadonlyMap<string, NpmCopy>,
        requirements: RuntimeRequirements,
        sideEffects: SideEffects,
        environment: Environment<"files">,
    ) {
        // store the release, its copy, its requirements and side effects
        this.release = release;
        this.directory = directory;
        this.dependencies = dependencies;
        this.requirements = requirements;
        this.sideEffects = sideEffects;
        this.#environment = environment;
    }

    /** List the peers it declares, which the tree it sits in provides. */
    get peers(): string[] {
        return PackageJson.peers(this.requirements);
    }

    /** List the peers it requires, which every package importing it provides beside it. */
    get requiredPeers(): string[] {
        return this.peers.filter((peer) => !PackageJson.isOptional(this.requirements, peer));
    }

    /** List the dependencies it imports, and those it installs as their required peers. */
    #provided(imported: ReadonlySet<string>): [string, NpmCopy][] {
        // take the imported packages, then each required peer this copy installs
        const included = new Set(
            [...this.dependencies.keys()].filter((each) => imported.has(each)),
        );
        for (const name of included) {
            const npmPackage = this.dependencies.get(name);
            for (const peer of npmPackage?.requiredPeers ?? []) {
                if (this.dependencies.has(peer)) {
                    included.add(peer);
                }
            }
        }

        return [...this.dependencies].filter(([each]) => included.has(each));
    }

    /** List this copy and every copy it requires, once each. */
    closure(): NpmCopy[] {
        // walk the dependencies once each
        const npmPackages = new Set<NpmCopy>();
        const pending: NpmCopy[] = [this];
        for (let npmPackage = pending.pop(); npmPackage !== undefined; npmPackage = pending.pop()) {
            if (!npmPackages.has(npmPackage)) {
                npmPackages.add(npmPackage);
                pending.push(...npmPackage.dependencies.values());
            }
        }

        return [...npmPackages];
    }

    /** Read the copy's runtimes: Bun alone when it or a dependency has a native addon. */
    runtimes(): Promise<readonly Runtime[]> {
        return this.#runtimes.get(async () => {
            // run on Bun alone with a native addon of its own
            const paths = await NpmCopy.paths(this.directory, this.#environment.files);
            if (paths.some((path) => PackageFile.isAddon(path))) {
                return [HOST_RUNTIME];
            }

            // run where every dependency runs
            const depended = await Promise.all(
                [...this.dependencies.values()].map(async (npmPackage) => npmPackage.runtimes()),
            );

            return Runtime.options.filter((runtime) =>
                depended.every((runtimes) => runtimes.includes(runtime)),
            );
        });
    }

    /** Build the copy in memory as ES modules in a mode, with an output per runtime. */
    async build(
        mode: BuildMode,
        store: (dependency: NpmCopy) => Promise<NpmDependency>,
        schedule: <Result>(work: () => Promise<Result>) => Promise<Result>,
    ): Promise<BuildReader> {
        // read the files and the copy's runtimes
        const files = await NpmCopy.files(this.directory, this.#environment.files);
        const runtimes = await this.runtimes();

        // write each runtime's conversion below the runtime
        const written = new Map<string, Uint8Array<ArrayBuffer>>();
        const writer = new BuildWriter(
            { write: async (path, bytes) => void written.set(path, bytes) },
            this.#environment.crypto,
        );
        const outputs: Record<string, PackageOutput> = {};
        const required = new Map<string, NpmCopy>();
        for (const runtime of runtimes) {
            const { output, imported } = await this.#convert(
                files,
                runtime,
                mode,
                writer,
                schedule,
            );
            outputs[runtime] = output;
            for (const [each, npmPackage] of imported) {
                required.set(each, npmPackage);
            }
        }

        // store the copies its modules import
        await Promise.all([...required.values()].map((npmPackage) => store(npmPackage)));
        const requires = Object.fromEntries(
            [...required]
                .map(([each, npmPackage]) => [each, npmPackage.release.package.version] as const)
                .toSorted(([left], [right]) => (left < right ? -1 : Number(left > right))),
        );
        const { integrity } = this.release;
        const manifest = await writer.finish({
            destack: DESTACK_VERSION,
            package: { ...this.release.package, integrity },
            role: "library",
            sideEffects: this.sideEffects,
            singletons: [],
            outputs,
            requires,
        });

        return new BuildReader(
            manifest,
            async (path) => new Blob([found(written, path)]).stream(),
            this.#environment.crypto,
            new BuildListCache(),
        );
    }

    /** Write the copy for one runtime: published modules for Bun, else converted ones. */
    async #convert(
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        runtime: Runtime,
        mode: BuildMode,
        writer: BuildWriter,
        schedule: <Result>(work: () => Promise<Result>) => Promise<Result>,
    ): Promise<{ readonly output: PackageOutput; readonly imported: [string, NpmCopy][] }> {
        // keep the published files for the host, its runtime loading no declarations, else convert them
        const converted =
            runtime === HOST_RUNTIME
                ? {
                      files: new Map(
                          [...files].filter(([path]) => !DECLARATION_PATTERN.test(path)),
                      ),
                      exports: {},
                      imported: new Set([...this.dependencies.keys(), ...this.peers]),
                  }
                : await new NpmConversion(
                      this.release.package.name,
                      [...this.dependencies.keys()],
                      this.peers,
                      runtime,
                      mode,
                      this.#environment,
                  ).convert(this.directory, files, schedule);
        await Promise.all(
            [...converted.files].map(([path, bytes]) => writer.write(`${runtime}/${path}`, bytes)),
        );

        // describe its exports, each importing the packages its converted modules import
        const imports = [...converted.imported].toSorted();
        const output: PackageOutput = {
            runtime,
            emit: true,
            workloads: {},
            views: {},
            directory: runtime,
            exports: Object.fromEntries(
                Object.entries(converted.exports).map(([subpath, module]) => [
                    subpath,
                    { path: `${runtime}/${module}`, imports, stylesheets: [], assets: [] },
                ]),
            ),
            peers: Object.fromEntries(
                this.peers
                    .filter((peer) => converted.imported.has(peer))
                    .toSorted()
                    .map((peer) => [
                        peer,
                        { isOptional: PackageJson.isOptional(this.requirements, peer) },
                    ]),
            ),
        };

        return { output, imported: this.#provided(converted.imported) };
    }

    /** List an installed copy's file paths in order, leaving its node_modules out. */
    static async paths(directory: string, files: FileSystem): Promise<string[]> {
        // list each file, links followed, in path order
        const entries = await files.readDirectory(directory, { recursive: true });
        const listed = entries
            .filter((entry) => entry.kind === "file" || entry.kind === "symlink")
            .map((entry) => ({ path: entry.name, isLink: entry.kind === "symlink" }))
            .filter(({ path }) => !path.split("/").includes("node_modules"));
        const paths = listed.map(({ path }) => path).toSorted();

        // refuse a link to a folder, whose files a recursive listing never lists
        const links = listed.filter((entry) => entry.isLink).map((entry) => entry.path);
        const linked = await Promise.all(links.map((path) => files.stat(join(directory, path))));
        const folder = links.find((_path, index) => nth(linked, index).kind === "directory");
        if (folder !== undefined) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `npm package folder link '${folder}' is invalid: npm packages must not link folders`,
            );
        }

        return paths;
    }

    /** Read every file of an installed copy by its path, leaving the copy's node_modules out. */
    static async files(
        directory: string,
        files: FileSystem,
    ): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
        // read the files a bounded number at a time
        const paths = await NpmCopy.paths(directory, files);
        const contents = new Map<string, Uint8Array<ArrayBuffer>>();
        for (let start = 0; start < paths.length; start += CONCURRENT_READS) {
            const batch = paths.slice(start, start + CONCURRENT_READS);
            const read = await Promise.all(
                batch.map((path) => files.readFile(join(directory, path))),
            );
            for (const [index, path] of batch.entries()) {
                contents.set(path, new Uint8Array(nth(read, index)));
            }
        }

        return contents;
    }
}
