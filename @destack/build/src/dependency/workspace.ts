import type { IndexedDeclarations } from "../build/message.ts";
import { DeclarationExport } from "../declaration/evaluation.ts";
import { dirname, join, relative } from "node:path";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import type { BunLockfile } from "@destack/package/bun";
import { DomainError } from "@destack/error";
import {
    type DeclarationDescription,
    type DependencyRelease,
    type PackageVersion,
    PackageJson,
    PackageName,
    PackageRole,
    type graph,
} from "@destack/package";
import { type BuildReader, BuildHost, BuildImage, BuildManifest } from "@destack/package/manifest";
import { Resolver } from "@destack/package/resolver";
import { BuildEngine } from "../build/engine.ts";
import { BuildMode, type BundleMode } from "@destack/package/build";
import { PRIMARY_RUNTIMES } from "@destack/package/runtime";
import { Digest, found, mapValues, nth, Ordinal, present, schema, Version } from "@destack/schema";
import { NpmInstallation, type NpmCopy } from "./npm.ts";
import { Bunfig, REGISTRY_VARIABLE } from "./bunfig.ts";
import type { WorkspaceRegistry } from "./registry.ts";
import { outputsOf, type PackageBuildOptions } from "../build/build.ts";
import type { Compiler } from "../build/compiler.ts";
import type { CompilerPool } from "../build/pool.ts";
import { BuildError } from "../error/index.ts";
import {
    Checkout,
    type CheckoutSnapshot,
    readLockedReleases,
    readLockfileMaybe,
    Project,
    readPackageJson,
    type SourceOptions,
    UNREAD_FILES,
} from "../source/index.ts";
import type { BuildCacheOutcome } from "../cache/index.ts";
import type { LocalBuildStore } from "../store/local.ts";
import type { DependencyBuild } from "./tree.ts";
import { TelemetryScope } from "@destack/telemetry";

/** The name and dependency groups of a package.json that an install resolves. */
const DeclaredPackage = schema.looseObject({
    name: schema.string(),
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    devDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    optionalDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The protocols of dependencies Bun links from disk, never asking a registry. */
const LOCAL_SPECIFIER = /^(?:workspace|file|link):/u;

/** The lockfile Bun writes at a workspace's root. */
const LOCKFILE = "bun.lock";

/** Toolchain packages excluded as optional peers from shipped closures. */
const DEV_PEER_PACKAGES: ReadonlySet<string> = new Set(["@destack/test", "@destack/build"]);

/** A member's evaluation: its declarations, and whether its build renders pages. */
const MemberEvaluation = schema.object({
    /** The declarations the member evaluated to. */
    declarations: schema.array(DeclarationExport),
    /** Whether its build renders pages, which run its dependencies' code. */
    isRendering: schema.boolean(),
});
/** A member's evaluation. */
type MemberEvaluation = schema.Infer<typeof MemberEvaluation>;

/** A Destack package of a workspace, compiled from its source. */
interface WorkspaceMember {
    /** The package's name. */
    readonly name: string;
    /** The package's directory. */
    readonly directory: string;
    /** The package's package.json and destack.json. */
    readonly packageJson: PackageJson;
    /** The names of the workspace members it requires. */
    readonly requires: readonly string[];
    /** The Destack packages it requires from outside the workspace. */
    readonly releases: readonly PackageVersion[];
    /** The npm packages it requires at run time, by import name, at their directories. */
    readonly npm: ReadonlyMap<string, string>;
}

/** A walk over the members a package requires, visiting each once. */
interface WorkspaceWalk {
    /** The resolver finding each dependency's directory. */
    readonly resolver: Resolver;
    /** The file system the members live on. */
    readonly files: FileSystem;
    /** The real directories of the workspace's members. */
    readonly directories: ReadonlySet<string>;
    /** Report whether the walk compiles a package from its source. */
    readonly compiled: (name: string) => boolean;
    /** The members visited, by directory. */
    readonly members: Map<string, WorkspaceMember>;
    /** The directories being visited, to refuse a cycle. */
    readonly visiting: Set<string>;
}

/** The options of a build of a workspace's root. */
export type WorkspaceBuildOptions = Omit<
    PackageBuildOptions,
    "directory" | "dependencies" | "links" | "engine" | "mode"
>;

/** Which members of a workspace build get their code graph indexed and attached. */
export type WorkspaceGraphMode = "none" | "root" | "all";

/** The options a workspace's members share. */
export type WorkspaceMemberOptions = Pick<WorkspaceBuildOptions, "signal" | "timeout" | "versions">;

/** The compilers a workspace builds with, and their store. */
export type WorkspaceCompilers = Pick<
    CompilerPool,
    "store" | "fingerprint" | "toolchain" | "use" | "pin" | "installation"
> &
    Partial<Pick<CompilerPool, "warm">>;

/** A release the workspace requires. */
export interface WorkspaceRelease {
    /** The release's image. */
    readonly image: BuildImage;
    /** The release's root build. */
    readonly root: DependencyRelease;
    /** Where the release comes from: the host as a builtin, or a registry pull. */
    readonly source: "host" | "registry";
}

/** The members a build compiles from source: all, or the publishing account's. */
export type WorkspaceSelection = "all" | "account";

/** The options of a workspace. */
export interface WorkspaceOptions {
    /** The resolver finding the members' dependencies, its engine the host's by default. */
    readonly resolver?: Resolver;
    /** Pull a release from outside the workspace into the store, answering its image's digest. */
    readonly pull?: (dependency: PackageVersion) => Promise<Digest>;
    /** Which members a build compiles from source, all by default. */
    readonly selection?: WorkspaceSelection;
    /** Resolve a builtin the host provides by package name, absent when not a builtin. */
    readonly host?: (name: string) => Promise<BuildImage | undefined>;
    /** The version every member is stamped at. */
    readonly version?: Version;
}

/** A workspace member's npm name. */
const MemberName = schema.looseObject({ name: schema.string().min(1) });

/** A checkout's Destack workspace. */
export class Workspace {
    /** The directory the workspace was opened at. */
    readonly directory: string;
    /** The members' compilers and their store. */
    readonly compilers: WorkspaceCompilers;
    /** The fingerprint of the toolchain building the members. */
    readonly toolchain: Digest;
    /** The files of the enclosing git checkout. */
    readonly checkout: Checkout;
    /** The git checkouts listed so far, the enclosing one first, then those of linked members. */
    #checkouts: Promise<readonly Checkout[]>;
    /** The npm packages the lockfile locks. */
    readonly npm: NpmInstallation;
    /** The resolver finding the members' dependencies, the engine's packages for every importer. */
    readonly resolver: Resolver;
    /** Pull a release from outside the workspace into the store, absent without a registry. */
    readonly pull: ((dependency: PackageVersion) => Promise<Digest>) | undefined;
    /** Resolve a builtin the host provides by package name, absent when not a builtin. */
    readonly host: ((name: string) => Promise<BuildImage | undefined>) | undefined;
    /** The version every member is stamped at, absent where each build gives its own. */
    readonly version: Version | undefined;
    /** The real directories of the workspace's members. */
    readonly #directories: ReadonlySet<string>;
    /** Which members compile from source. */
    readonly #selection: WorkspaceSelection;
    /** The members visited so far, by account and directory. */
    readonly #members = new Map<string, Map<string, WorkspaceMember>>();
    /** Each member's stored build, by directory and build shape. */
    readonly #builds = new Map<string, Map<string, Promise<DependencyBuild>>>();
    /** Each member's image, by directory and options. */
    readonly #images = new Map<string, Map<string, Promise<Digest>>>();
    /** Each member's attached graph, by directory and options. */
    readonly #graphs = new Map<string, Map<string, Promise<void>>>();
    /** Each member's released build, by source build and versions. */
    readonly #releases = new Map<string, Promise<Digest>>();
    /** Each manifest read, by digest. */
    readonly #manifests = new Map<Digest, Promise<BuildManifest>>();

    /** Store the workspace's shared state. */
    private constructor(
        directory: string,
        compilers: WorkspaceCompilers,
        shared: {
            readonly toolchain: Digest;
            readonly checkout: Checkout;
            readonly npm: NpmInstallation;
            readonly directories: ReadonlySet<string>;
            readonly resolver: Resolver;
        },
        options: WorkspaceOptions,
    ) {
        // store the directory, compilers and key inputs
        this.directory = directory;
        this.compilers = compilers;
        this.toolchain = shared.toolchain;
        this.checkout = shared.checkout;
        this.#checkouts = Promise.resolve([shared.checkout]);
        this.npm = shared.npm;
        this.#directories = shared.directories;

        // store the resolver, host, version, links and selection
        this.resolver = shared.resolver;
        this.pull = options.pull;
        this.host = options.host;
        this.version = options.version;
        this.#selection = options.selection ?? "all";
    }

    /** Read the git checkout enclosing a member's directory, listing a linked member's once. */
    async checkoutOf(directory: string): Promise<Checkout> {
        // list the checkout of a directory no listed checkout encloses, one listing at a time
        const enclosing = (checkouts: readonly Checkout[]) =>
            checkouts.find((each) => !relative(each.root, directory).startsWith(".."));
        const listed = this.#checkouts.then(async (checkouts) =>
            enclosing(checkouts) === undefined
                ? [...checkouts, await Checkout.list(directory, this.compilers.store.environment)]
                : checkouts,
        );
        this.#checkouts = listed;

        return present(enclosing(await listed), `the git checkout of '${directory}'`);
    }

    /** Open a checkout's workspace. */
    static open(
        directory: string,
        compilers: WorkspaceCompilers,
        options: WorkspaceOptions = {},
    ): Promise<Workspace> {
        const { telemetry } = compilers.store.environment;
        return TelemetryScope.of(import.meta.destack.package, telemetry).span(
            "destack.workspace.open",
            {},
            () => Workspace.#open(directory, compilers, options),
        );
    }

    /** Install a directory's dependencies, returning the lockfile. */
    static async install(
        directory: string,
        environment: Environment<"files" | "process">,
        options: {
            /** Whether to install a release: by its lock, without devDependencies. */
            readonly isFrozen: boolean;
            readonly signal: AbortSignal;
            /** The universe's registry, which only a bunfig routing Destack scopes asks. */
            readonly registry: WorkspaceRegistry;
        },
    ): Promise<string | undefined> {
        // install at the lockfile's workspace, else at the directory
        const { files } = environment;
        const lockfile = await readLockfileMaybe(directory, files);

        // refuse a frozen install of dependencies without a lockfile
        if (lockfile === undefined && options.isFrozen) {
            const authored = DeclaredPackage.parse(
                JSON.parse(await files.readTextFile(join(directory, "package.json"))),
            );
            if (Object.keys(authored.dependencies ?? {}).length > 0) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `dependencies of '${authored.name}' are invalid: missing lockfile, so run bun install and commit bun.lock`,
                );
            }

            return undefined;
        }
        const root = lockfile === undefined ? directory : await Workspace.#locate(lockfile, files);
        const manifest = DeclaredPackage.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );

        // read the scopes the bunfig routes to the universe, refusing a served one it leaves to npm
        const { scopes } = await Bunfig.read(root, files);
        const registry = scopes.length === 0 ? undefined : options.registry;
        if (registry !== undefined) {
            await Workspace.#requireRouted(Workspace.#declared(manifest), scopes, registry);
        }
        const dependencies =
            lockfile === undefined
                ? []
                : await Workspace.#dependencies(lockfile, files, options.isFrozen);
        const scoped = dependencies.filter((dependency) =>
            scopes.some((scope) => dependency.startsWith(`${scope}/`)),
        );
        if (options.isFrozen && lockfile !== undefined && scoped.length > 0) {
            Workspace.#requireLocked(lockfile, dependencies, scoped);
        }

        // find whether the lock resolves Destack packages in another universe
        const isForeign =
            lockfile !== undefined &&
            registry !== undefined &&
            Workspace.#isForeign(lockfile, await registry.url(), scopes);

        // forget a foreign lock's Destack releases and installation, which another universe built
        //  under the same versions
        if (isForeign) {
            await lockfile.unlock(scopes, files);
            await files.remove(join(root, "node_modules"), { recursive: true, force: true });
        }
        let command: string[];
        // resolve a foreign lock's removed releases again over its npm versions, saving the lock
        if (isForeign) {
            command = ["install"];
        }
        // update the Destack packages without saving
        else if (scoped.length > 0) {
            command = ["update", ...scoped, "--no-save"];
        }
        // install by the lock, from the cache where it can
        else {
            command = [
                "install",
                ...(options.isFrozen ? ["--frozen-lockfile", "--prefer-offline"] : []),
            ];
        }

        // leave out the devDependencies of a release, such as the sibling apps a checkout links
        const omitted = options.isFrozen ? ["--omit=dev"] : [];
        await Workspace.#run([...command, ...omitted], root, environment, options);

        // answer the lockfile, none without dependencies
        const written = join(root, LOCKFILE);

        return (await files.exists(written)) ? written : undefined;
    }

    /** Add dependencies to a package, routing each scope the universe serves to its registry. */
    static async add(
        directory: string,
        specifiers: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            /** The names of the packages the engine provides, which no package depends on. */
            readonly engine: ReadonlySet<string>;
            readonly signal: AbortSignal;
        },
    ): Promise<void> {
        // refuse a package the engine provides
        const names = specifiers.map((specifier) => Workspace.#name(specifier));
        const provided = names.filter((name) => options.engine.has(name));
        if (provided.length > 0) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependencies '${provided.join("', '")}' are invalid: the engine provides them`,
            );
        }

        // route the scopes of the packages the universe serves
        const { files } = environment;
        const { registry } = options;
        const bunfig = await Bunfig.read(directory, files);
        const served = await Promise.all(
            names.map(async (name) => {
                const scope = Workspace.#scope(name);
                const isServed =
                    scope !== undefined &&
                    !bunfig.scopes.includes(scope) &&
                    (await registry.serves(name));

                return isServed ? [scope] : [];
            }),
        );
        const routed = bunfig.with([...bunfig.scopes, ...served.flat()]);
        if (routed.text !== bunfig.text) {
            await routed.write(directory, files);
        }

        // add them through Bun
        await Workspace.#run(["add", ...specifiers], directory, environment, options);
    }

    /** Remove dependencies from a package, dropping the routes no dependency takes any more. */
    static async remove(
        directory: string,
        names: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            readonly signal: AbortSignal;
        },
    ): Promise<void> {
        // remove them through Bun
        const { files } = environment;
        await Workspace.#run(["remove", ...names], directory, environment, options);

        // keep the routes of its own scope and of the scopes it still depends on
        const manifest = DeclaredPackage.parse(
            JSON.parse(await files.readTextFile(join(directory, "package.json"))),
        );
        const packages = [manifest.name, ...Workspace.#declared(manifest)];
        const scopes = new Set(packages.map((name) => Workspace.#scope(name)));
        const bunfig = await Bunfig.read(directory, files);
        const routed = bunfig.with(bunfig.scopes.filter((scope) => scopes.has(scope)));
        if (routed.text !== bunfig.text) {
            await routed.write(directory, files);
        }
    }

    /** Update a package's dependencies within their ranges, all of them without names. */
    static async update(
        directory: string,
        names: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            readonly signal: AbortSignal;
        },
    ): Promise<void> {
        await Workspace.#run(["update", ...names], directory, environment, options);
    }

    /** Run Bun's package manager in a directory without scripts, routing scopes to the registry. */
    static async #run(
        words: readonly string[],
        directory: string,
        environment: Environment<"files" | "process">,
        options: { readonly registry: WorkspaceRegistry; readonly signal: AbortSignal },
    ): Promise<void> {
        // run Bun as Bun, reading the registry's address only for a bunfig routing scopes
        const { files, process } = environment;
        const { registry, signal } = options;
        const { scopes } = await Bunfig.read(directory, files);
        const ran = await process.run([process.executable, ...words, "--ignore-scripts"], {
            workingDirectory: directory,
            variables: {
                ...process.variables,
                BUN_BE_BUN: "1",
                ...(scopes.length === 0 ? {} : { [REGISTRY_VARIABLE]: await registry.url() }),
            },
            signal,
        });

        // fail with Bun's message
        signal.throwIfAborted();
        if (ran.code !== 0) {
            const message = new TextDecoder().decode(ran.stderr).trim();
            const { name } = DeclaredPackage.parse(
                JSON.parse(await files.readTextFile(join(directory, "package.json"))),
            );
            const command = ["bun", ...words].join(" ");
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependencies of '${name}' are invalid: '${command}' exited with status ${ran.code}: ${message}`,
            );
        }
    }

    /** Refuse a Destack package whose scope the bunfig leaves to npm, where anyone may claim it. */
    static async #requireRouted(
        dependencies: readonly string[],
        scopes: readonly string[],
        registry: WorkspaceRegistry,
    ): Promise<void> {
        // ask the universe for each scoped package the bunfig sends to npm
        const unrouted = dependencies.filter((name) => {
            const scope = Workspace.#scope(name);

            return scope !== undefined && !scopes.includes(scope);
        });
        const served = await Promise.all(
            unrouted.map(async (name) => ((await registry.serves(name)) ? [name] : [])),
        );
        const [first] = served.flat();
        if (first !== undefined) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependency '${first}' is invalid: bunfig.toml sends its scope to npm, so add it with destack add`,
            );
        }
    }

    /** List the names a package.json resolves from registries, leaving local links. */
    static #declared(manifest: schema.Infer<typeof DeclaredPackage>): string[] {
        const groups = [
            manifest.dependencies,
            manifest.devDependencies,
            manifest.optionalDependencies,
        ];

        return groups.flatMap((group) =>
            Object.entries(group ?? {})
                .filter(([, specifier]) => !LOCAL_SPECIFIER.test(specifier))
                .map(([name]) => name),
        );
    }

    /** Read a dependency's name from what Bun adds, such as `@acme/charts@^1.0.0`. */
    static #name(specifier: string): string {
        const at = specifier.indexOf("@", 1);

        return at < 0 ? specifier : specifier.slice(0, at);
    }

    /** Read a package name's scope, such as `@acme`, absent for an unscoped name. */
    static #scope(name: string): string | undefined {
        return name.startsWith("@") ? name.slice(0, name.indexOf("/")) : undefined;
    }

    /** Report whether a lock pins a Destack scope's package outside a universe's npm address. */
    static #isForeign(lockfile: BunLockfile, url: string, scopes: readonly string[]): boolean {
        return lockfile
            .releases()
            .some(
                ([, [release, address]]) =>
                    scopes.some((scope) => release.startsWith(`${scope}/`)) &&
                    !address.startsWith(url),
            );
    }

    /** Read the names each member of a locked workspace declares, less the members themselves. */
    static async #dependencies(
        lockfile: BunLockfile,
        files: FileSystem,
        isFrozen: boolean,
    ): Promise<string[]> {
        const declared = await Promise.all(
            Object.keys(lockfile.workspaces).map(async (member) => {
                const path = join(lockfile.directory, member, "package.json");
                const manifest = DeclaredPackage.parse(JSON.parse(await files.readTextFile(path)));

                return [
                    ...Object.keys(manifest.dependencies ?? {}),
                    ...Object.keys(isFrozen ? {} : (manifest.devDependencies ?? {})),
                    ...Object.keys(manifest.optionalDependencies ?? {}),
                ];
            }),
        );

        // skip the workspace's own members, which the install links
        const members = new Set(Object.values(lockfile.workspaces).map((member) => member.name));

        return [...new Set(declared.flat())].filter((name) => !members.has(name)).toSorted();
    }

    /** Refuse a lock missing an npm dependency, as a frozen install promises. */
    static #requireLocked(
        lockfile: BunLockfile,
        dependencies: readonly string[],
        scoped: readonly string[],
    ): void {
        // find the npm dependencies no lock entry resolves, at the top or nested below a parent
        const keys = Object.keys(lockfile.packages);
        const unlocked = dependencies.filter(
            (name) =>
                !scoped.includes(name) &&
                !keys.some((key) => key === name || key.endsWith(`/${name}`)),
        );
        if (unlocked.length > 0) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependencies '${unlocked.join("', '")}' are invalid: missing from bun.lock, so run bun install and commit bun.lock`,
            );
        }
    }

    /** Read the members, checkout, toolchain and npm releases. */
    static async #open(
        directory: string,
        compilers: WorkspaceCompilers,
        options: WorkspaceOptions,
    ): Promise<Workspace> {
        // read the members by their real directories
        const { environment } = compilers.store;
        const { files } = environment;
        const lockfile = await readLockfileMaybe(directory, files);
        const workspace =
            lockfile === undefined
                ? await files.realPath(directory)
                : await Workspace.#locate(lockfile, files);
        const members = new Set(
            await Promise.all(
                (lockfile === undefined
                    ? [[".", undefined] as const]
                    : Object.entries(lockfile.workspaces).map(
                          ([path, member]) => [path, member.name] as const,
                      )
                ).map(async ([path, memberName]) => {
                    const location = join(workspace, path);

                    return await files.realPath(location).catch((cause: unknown) => {
                        if (!FileSystemError.is(cause, "FILE_NOT_FOUND")) {
                            throw cause;
                        }
                        throw BuildError.of(
                            "MEMBER_NOT_FOUND",
                            `workspace member '${memberName ?? path}' at '${location}' not found`,
                            { cause },
                        );
                    });
                }),
            ),
        );

        // read the toolchain, checkout, conversion fingerprint and engine resolver in parallel
        const locked = lockfile === undefined ? {} : readLockedReleases(lockfile);
        const [toolchain, checkout, conversion, resolver] = await Promise.all([
            compilers.fingerprint.digest(),
            Checkout.list(workspace, environment),
            compilers.fingerprint.conversion(),
            options.resolver === undefined
                ? compilers.toolchain().then((opened) => opened.engine(files))
                : Promise.resolve(options.resolver),
        ]);
        const npm = compilers.installation(locked, conversion);

        return new Workspace(
            directory,
            compilers,
            { toolchain, checkout, npm, directories: members, resolver },
            options,
        );
    }

    /** Read a package with the members it requires, built in a mode. */
    async package(directory: string, mode: BundleMode): Promise<WorkspacePackage> {
        // select the members to compile
        const { files } = this.compilers.store.environment;
        const root = await files.realPath(directory);
        const { packages } = this.resolver;
        const account = PackageName.split(
            (await readPackageJson(root, this.resolver)).package.name,
        ).handle;

        // compile the account's own packages, taking the engine's from the engine alone
        const scope = this.#selection === "all" ? "" : account;
        const compiled = (name: string) =>
            this.#selection === "all" ||
            (PackageName.split(name).handle === account && !packages.has(name));

        // walk the members it requires
        let members = this.#members.get(scope);
        if (members === undefined) {
            members = new Map();
            this.#members.set(scope, members);
        }
        const walk = {
            resolver: this.resolver,
            files,
            directories: this.#directories,
            compiled,
            members,
            visiting: new Set<string>(),
        };
        const visited = await Workspace.#visit(root, walk);

        // require a development build's fixture apps, compiled from source
        const fixtures = mode === "development" ? await Workspace.#fixtures(visited, walk) : [];
        const developed =
            fixtures.length === 0
                ? visited
                : { ...visited, requires: [...new Set([...visited.requires, ...fixtures])] };

        // log the members it requires, and the releases and npm packages each requires
        const ordered = Workspace.#ordered(developed, members);
        for (const member of ordered) {
            this.compilers.store.scope.log.debug("destack.workspace.member", {
                "destack.package.name": member.name,
                "destack.workspace.requires": [...member.requires],
                "destack.workspace.releases": member.releases.map((each) => each.name),
                "destack.workspace.npm": [...member.npm.keys()],
            });
        }

        return new WorkspacePackage(ordered, mode, this);
    }

    /** Read the members' directories by package name. */
    async members(): Promise<Readonly<Record<string, string>>> {
        const { files } = this.compilers.store.environment;
        const named = await Promise.all(
            [...this.#directories].map(async (directory) => {
                // read each member's npm name
                const text = await files.readTextFile(join(directory, "package.json"));
                const { name } = MemberName.parse(JSON.parse(text));

                return [name, directory] as const;
            }),
        );

        return Object.fromEntries(named);
    }

    /** Read a stored build's manifest once. */
    manifest(digest: Digest): Promise<BuildManifest> {
        let read = this.#manifests.get(digest);
        if (read === undefined) {
            read = this.compilers.store.get(digest);
            this.#manifests.set(digest, read);
        }

        return read;
    }

    /** Take a member's stored build once per directory, mode and mapping. */
    build(
        member: WorkspaceMember,
        mode: BundleMode,
        isMapped: boolean,
        start: () => Promise<DependencyBuild>,
    ): Promise<DependencyBuild> {
        return Workspace.#onceByShape(
            this.#builds,
            member.directory,
            JSON.stringify({ mode, isMapped }),
            start,
        );
    }

    /** Attach a member's graph once per options. */
    graph(
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        mode: BundleMode,
        closure: readonly string[],
        start: () => Promise<void>,
    ): Promise<void> {
        return Workspace.#once(this.#graphs, member, shared, mode, closure, start);
    }

    /** Take a member's image once per options. */
    image(
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        mode: BundleMode,
        closure: readonly string[],
        start: () => Promise<Digest>,
    ): Promise<Digest> {
        return Workspace.#once(this.#images, member, shared, mode, closure, start);
    }

    /** Take a build's released manifest once per target versions. */
    release(key: string, start: () => Promise<Digest>): Promise<Digest> {
        // start it once, forgetting a failed attempt
        let value = this.#releases.get(key);
        if (value === undefined) {
            value = start().catch((error: unknown) => {
                this.#releases.delete(key);
                throw error;
            });
            this.#releases.set(key, value);
        }

        return value;
    }

    /** Take a member's value once per directory and options. */
    static #once<Value>(
        started: Map<string, Map<string, Promise<Value>>>,
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        mode: BundleMode,
        closure: readonly string[],
        start: () => Promise<Value>,
    ): Promise<Value> {
        // key by the closure's versions and the mode
        const names = new Set([member.name, ...closure]);
        const versions = Object.entries(shared.versions ?? {})
            .filter(([name]) => names.has(name))
            .toSorted(([left], [right]) => Ordinal.compare(left, right));

        return Workspace.#onceByShape(
            started,
            member.directory,
            JSON.stringify({ versions, mode }),
            start,
        );
    }

    /** Take a member's value once per directory and shape key. */
    static #onceByShape<Value>(
        started: Map<string, Map<string, Promise<Value>>>,
        directory: string,
        shaping: string,
        start: () => Promise<Value>,
    ): Promise<Value> {
        // start it once
        let byOptions = started.get(directory);
        if (byOptions === undefined) {
            byOptions = new Map();
            started.set(directory, byOptions);
        }
        let value = byOptions.get(shaping);
        if (value === undefined) {
            value = start();
            byOptions.set(shaping, value);
        }

        return value;
    }

    /** Order a member's closure in build order, the member last. */
    static #ordered(
        member: WorkspaceMember,
        members: ReadonlyMap<string, WorkspaceMember>,
    ): WorkspaceMember[] {
        // walk the requirements depth first by name
        const named = new Map([...members.values()].map((each) => [each.name, each] as const));
        const ordered: WorkspaceMember[] = [];
        const placed = new Set<string>();
        const pending: { readonly member: WorkspaceMember; readonly isExpanded: boolean }[] = [
            { member, isExpanded: false },
        ];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            // place an expanded member once
            if (next.isExpanded) {
                if (!placed.has(next.member.name)) {
                    placed.add(next.member.name);
                    ordered.push(next.member);
                }
            }
            // expand an unplaced member after its requirements
            else if (!placed.has(next.member.name)) {
                pending.push({ member: next.member, isExpanded: true });
                for (const name of next.member.requires.toReversed()) {
                    pending.push({ member: found(named, name), isExpanded: false });
                }
            }
        }

        return ordered;
    }

    /** Visit a member and the members it requires. */
    static async #visit(from: string, walk: WorkspaceWalk): Promise<WorkspaceMember> {
        // take a visited member, refusing a cycle
        const known = walk.members.get(from);
        if (known !== undefined) {
            return known;
        }
        if (walk.visiting.has(from)) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `workspace dependency '${from}' is invalid: part of a dependency cycle`,
            );
        }
        walk.visiting.add(from);
        const engine = walk.resolver.packages;
        const read = await readPackageJson(from, walk.resolver);
        const name = read.package.name;

        // resolve every dependency in parallel before descending into workspace members
        const imported = await Project.imports(from, read, engine, walk.files);
        const packageJson = { ...read, dependencies: { ...read.dependencies, ...imported } };
        const listed = packageJson.definition.extensions ?? [];
        const requires: string[] = [];
        const releases: PackageVersion[] = [];
        const npm = new Map<string, string>();
        const dependencies = { ...packageJson.dependencies, ...packageJson.optionalDependencies };
        const peers = PackageJson.peers(packageJson);
        const candidates = [...new Set([...Object.keys(dependencies), ...peers, ...listed])];
        const inspected = await Promise.all(
            candidates.map(async (dependency) => {
                // leave optional toolchain peers and type-only npm packages out of shipped closures
                const isPeer =
                    peers.includes(dependency) && !Object.hasOwn(dependencies, dependency);
                const isOptional =
                    !listed.includes(dependency) && PackageJson.isOptional(packageJson, dependency);
                if (
                    (isPeer && isOptional && DEV_PEER_PACKAGES.has(dependency)) ||
                    dependency.startsWith("@types/")
                ) {
                    return undefined;
                }

                // find the dependency's directory and whether it is a Destack package
                const installed = await walk.resolver.directory(dependency, from);
                const resolved =
                    installed === undefined ? undefined : await walk.files.realPath(installed);
                if (resolved === undefined && !isOptional) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `dependency '${dependency}' of '${name}' is invalid: missing`,
                    );
                }
                if (resolved === undefined) {
                    return undefined;
                }
                const isDestack = await walk.files.exists(join(resolved, "destack.json"));
                const isEngine = installed !== undefined && engine.get(dependency) === installed;
                const isMember =
                    (walk.directories.has(resolved) || isEngine) &&
                    (!isDestack || walk.compiled(dependency));

                return { dependency, resolved, isPeer, isOptional, isDestack, isMember };
            }),
        );
        for (const entry of inspected) {
            if (entry === undefined) {
                continue;
            }
            const { dependency, resolved, isPeer, isOptional, isDestack, isMember } = entry;
            // take a Destack member, compiled from its source
            if (isMember && isDestack) {
                requires.push((await Workspace.#visit(resolved, walk)).name);
            }
            // take a required Destack package from outside the workspace as a release
            else if (!isMember && isDestack && !isOptional) {
                releases.push((await readPackageJson(resolved, walk.resolver)).package);
            }
            // take an npm package from outside the workspace, leaving an npm peer to the host
            else if (!isMember && !isDestack && !isPeer) {
                npm.set(dependency, resolved);
            }
        }
        const visited = { name, directory: from, packageJson, requires, releases, npm };
        walk.members.set(from, visited);

        return visited;
    }

    /** Visit a member's fixture apps, and return their names. */
    static async #fixtures(member: WorkspaceMember, walk: WorkspaceWalk): Promise<string[]> {
        // find the devDependencies with a definition
        const developed = Object.keys(member.packageJson.devDependencies ?? {});
        const directories = await Promise.all(
            developed.map(async (name) => {
                // find the devDependency's directory and definition
                const installed = await walk.resolver.directory(name, member.directory);
                const resolved = present(installed, `devDependency '${name}' of '${member.name}'`);
                const real = await walk.files.realPath(resolved);
                const isDestack = await walk.files.exists(join(real, "destack.json"));

                return isDestack ? [real] : [];
            }),
        );

        // visit the apps and bridges among them
        const fixtures: string[] = [];
        for (const directory of directories.flat()) {
            const read = await readPackageJson(directory, walk.resolver);
            if (PackageRole.isInstallable(read.definition.role)) {
                fixtures.push((await Workspace.#visit(directory, walk)).name);
            }
        }

        return fixtures;
    }

    /** Find the workspace a lockfile belongs to, past a link to it. */
    static async #locate(lockfile: BunLockfile, files: FileSystem): Promise<string> {
        return dirname(await files.realPath(join(lockfile.directory, "bun.lock")));
    }
}

/** A package's development server in its compiler, stopped once disposed. */
export class DevelopmentServer implements AsyncDisposable {
    /** The Unix socket it answers on. */
    readonly socket: string;
    /** The package's own files its declarations' evaluation loaded. */
    readonly modules: readonly string[];
    /** The declarations the package evaluated to. */
    readonly declarations: readonly DeclarationExport[];
    /** The compilers the server runs in. */
    readonly #compilers: WorkspaceCompilers;
    /** The build options it serves the package with. */
    readonly #options: PackageBuildOptions;
    /** Release the compiler it keeps warm. */
    readonly #release: () => void;

    /** Hold a server a pinned compiler started. */
    constructor(
        served: Pick<DevelopmentServer, "socket" | "modules" | "declarations">,
        compilers: WorkspaceCompilers,
        options: PackageBuildOptions,
        release: () => void,
    ) {
        // set what it serves, and the compiler it serves from
        this.socket = served.socket;
        this.modules = served.modules;
        this.declarations = served.declarations;
        this.#compilers = compilers;
        this.#options = options;
        this.#release = release;
    }

    /** Evaluate the package's declarations again, as the server evaluated them. */
    async evaluate(): Promise<Pick<DevelopmentServer, "modules" | "declarations">> {
        const { directory } = this.#options;

        return await this.#compilers.use(directory, (compiler) => compiler.evaluate(this.#options));
    }

    /** Stop the server, releasing its compiler even when stopping fails. */
    async [Symbol.asyncDispose](): Promise<void> {
        try {
            const { directory } = this.#options;
            await this.#compilers.use(directory, (compiler) => compiler.stopServing());
        } finally {
            this.#release();
        }
    }
}

/** A workspace package with the members it requires. */
export class WorkspacePackage {
    /** The members of the package's closure in build order, the package last. */
    readonly members: readonly WorkspaceMember[];
    /** The package's own member. */
    readonly root: WorkspaceMember;
    /** How its builds bundle. */
    readonly mode: BundleMode;
    /** The package's workspace. */
    readonly workspace: Workspace;
    /** The members, by package name. */
    readonly #named: ReadonlyMap<string, WorkspaceMember>;
    /** Each member's source snapshot captured lazily on first build, by directory. */
    readonly #snapshots = new Map<string, Promise<CheckoutSnapshot>>();
    /** Each member's sorted npm release strings, computed once per member. */
    readonly #npmReleaseLists = new Map<string, Promise<readonly string[]>>();
    /** The releases the members require, resolved on first use. */
    #releases: Promise<ReadonlyMap<string, WorkspaceRelease>> | undefined;
    /** The spans and durations of the members' builds and images. */
    readonly #scope: TelemetryScope;

    /** Store a closure's members in build order. */
    constructor(members: readonly WorkspaceMember[], mode: BundleMode, workspace: Workspace) {
        // store the members, the package, its mode and its workspace
        this.members = members;
        this.root = nth(members, members.length - 1);
        this.mode = mode;
        this.workspace = workspace;
        this.#named = new Map(members.map((member) => [member.name, member]));
        this.#scope = TelemetryScope.of(
            import.meta.destack.package,
            workspace.compilers.store.environment.telemetry,
        );
    }

    /** Resolve the releases the members require, once. */
    #resolvedReleases(): Promise<ReadonlyMap<string, WorkspaceRelease>> {
        this.#releases ??= this.#resolveReleases();

        return this.#releases;
    }

    /** Resolve each required release and host builtin to its image on demand. */
    async #resolveReleases(): Promise<ReadonlyMap<string, WorkspaceRelease>> {
        // resolve one host builtin by name, recording its image and root once
        const releases = new Map<string, WorkspaceRelease>();
        const { host, pull } = this.workspace;
        const resolveHost = async (name: string): Promise<WorkspaceRelease | undefined> => {
            // reuse a host builtin already resolved in this pass
            const existing = releases.get(name);
            if (existing !== undefined) {
                return existing;
            }
            const image = host === undefined ? undefined : await host(name);
            if (image === undefined) {
                return undefined;
            }
            const root = present((await this.#store.entriesOf(image))[name], `the root of ${name}`);
            const resolved: WorkspaceRelease = { image, root, source: "host" };
            releases.set(name, resolved);

            return resolved;
        };

        // resolve every direct release required by workspace members: host builtin first, else registry
        const queue: string[] = [];
        const missing: string[] = [];
        const direct = new Map<string, PackageVersion>();
        for (const member of this.members) {
            const ranges = PackageJson.ranges(member.packageJson);
            for (const dependency of member.releases) {
                const resolved = await resolveHost(dependency.name);
                if (resolved !== undefined) {
                    const { version } = (await this.workspace.manifest(resolved.image.root))
                        .package;
                    const range = ranges[dependency.name] ?? "*";
                    if (!Version.meets(version, range)) {
                        throw BuildError.of(
                            "DEPENDENCY_INVALID",
                            `dependency '${dependency.name}' of '${member.name}' is invalid: requires '${range}' and the host provides '${version}'`,
                        );
                    }
                    queue.push(...resolved.image.builtins);
                    continue;
                }
                if (!direct.has(dependency.name)) {
                    direct.set(dependency.name, dependency);
                    if (pull === undefined) {
                        missing.push(dependency.name);
                    }
                }
            }
        }
        if (missing.length > 0) {
            const names = missing.toSorted().join(", ");
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `workspace is invalid: missing registry for Destack packages '${names}'`,
            );
        }

        // resolve each non-host release to its image and root build
        for (const dependency of direct.values()) {
            const image = await this.#store.image(
                await present(pull, "the registry pull")(dependency),
            );
            const entries = await this.#store.entriesOf(image);
            const root = present(entries[dependency.name], `the root of ${dependency.name}`);
            releases.set(dependency.name, { image, root, source: "registry" });
            queue.push(...image.builtins);
        }

        // add the host's packages whose build extensions write modules into an app on the engine
        const { resolver } = this.workspace;
        const isEngined = this.members.some(
            (member) => member.packageJson.engines["destack"] !== undefined,
        );
        if (host !== undefined && isEngined) {
            const engine = await Promise.all(
                [...resolver.packages.values()].map((directory) =>
                    readPackageJson(directory, resolver),
                ),
            );
            const extending = engine.filter((each) => each.definition.build !== undefined);
            queue.push(...extending.map((each) => each.package.name));
        }

        // expand transitive host builtins required by resolved images
        while (queue.length > 0) {
            const name = present(queue.pop(), "queued builtin name");
            if (releases.has(name)) {
                continue;
            }
            const resolved = await resolveHost(name);
            if (resolved !== undefined) {
                queue.push(...resolved.image.builtins);
            }
        }

        return releases;
    }

    /** The store the workspace's members build into. */
    get #store(): LocalBuildStore {
        return this.workspace.compilers.store;
    }

    /** Build the root with the given outputs. */
    async build(request: Omit<WorkspaceBuildOptions, "versions">): Promise<BuildReader> {
        // build the dependencies at the toolchain's version, which images stamp releases over
        const { signal, timeout, ...given } = request;
        const shared = {
            ...(signal === undefined ? {} : { signal }),
            ...(timeout === undefined ? {} : { timeout }),
        };
        const stored = await this.#storeEach(shared, this.#dependencies);

        // take the root's stored build with the given outputs
        const dependencies = await this.#inputs(this.root, stored);
        const options = await this.#options(this.root, { ...shared, ...given }, dependencies);
        const built = await this.#build(this.root, options);
        const manifest =
            this.mode === "development" ? await this.#release(this.root, built, {}) : built;
        await this.#store.use([manifest]);

        return await this.#store.contents(manifest);
    }

    /** Serve the root live from its compiler, its dependencies built first. */
    async serve(): Promise<DevelopmentServer> {
        // build the dependencies, then take the root's build options kept warm for live edits
        const stored = await this.#storeEach({}, this.#dependencies);
        const dependencies = await this.#inputs(this.root, stored);
        const outputs = outputsOf(this.root.packageJson);
        const options = await this.#options(this.root, { outputs, isWarm: true }, dependencies);

        // start the server on the package's compiler, kept warm for it until the server stops
        const { directory } = this.root;
        const { compilers } = this.workspace;
        const pinned = await compilers.pin(directory, (compiler) => compiler.serve(options));

        return new DevelopmentServer(pinned.result, compilers, options, pinned.release);
    }

    /** Make an image of the root's build with every build it runs with. */
    async image(
        root: Digest,
        shared: WorkspaceMemberOptions,
        graph: WorkspaceGraphMode,
    ): Promise<Digest> {
        // build the members it runs with, attaching the graphs asked for
        const members = await this.#storeEach(shared, this.#dependencies);
        if (graph === "all") {
            await Promise.all([
                this.attachGraph(root, members),
                ...this.#dependencies.map((member) =>
                    this.#attachMemberGraph(member, found(members, member.name), members),
                ),
            ]);
        }
        // index only the root build, which publishers, installations and gateways read
        else if (graph === "root") {
            await this.attachGraph(root, members);
        }

        return await this.#image(this.root, root, members, shared);
    }

    /** Make the host of the builtin members, as a layer hosts the builtins it ships. */
    async host(shared: WorkspaceMemberOptions): Promise<BuildHost> {
        // build and image only builtin members and their closures
        const builtins = this.members.filter(
            (member) => member.packageJson.definition.role === "builtin",
        );
        if (builtins.length === 0) {
            return await BuildHost.of([], (digest) => this.workspace.manifest(digest));
        }
        const needed = [
            ...new Set(builtins.flatMap((member) => [member, ...this.#closureOf(member)])),
        ];
        const imaged = await this.#images(shared, "none", needed);
        const images = await Promise.all(
            builtins.map((member) => this.#store.image(found(imaged, member.name).image)),
        );

        return await BuildHost.of(images, (digest) => this.workspace.manifest(digest));
    }

    /** Build an image of every member by name. */
    async images(
        shared: WorkspaceMemberOptions,
        graph: WorkspaceGraphMode,
    ): Promise<ReadonlyMap<string, { readonly build: DependencyBuild; readonly image: Digest }>> {
        return await this.#images(shared, graph, this.members);
    }

    /** Build an image of each given member and its closure by name. */
    async #images(
        shared: WorkspaceMemberOptions,
        graph: WorkspaceGraphMode,
        members: readonly WorkspaceMember[],
    ): Promise<ReadonlyMap<string, { readonly build: DependencyBuild; readonly image: Digest }>> {
        // start each member's build and store the npm packages
        const started = this.#startEach(shared, members, graph);
        const installed = this.#storeInstalled(members);

        // make each member's image once its closure is built
        const imaged = members.map(async (member) => {
            // wait for the member's build and its closure's
            const built = new Map<string, DependencyBuild>();
            for (const each of [member, ...this.#closureOf(member)]) {
                built.set(each.name, await found(started, each.name));
            }

            // attach its graph when requested, then make its image
            const build = found(built, member.name);
            const closure = this.#closureOf(member).map((each) => each.name);
            const isIndexed = graph === "all" || (graph === "root" && member === this.root);
            if (isIndexed) {
                await this.workspace.graph(member, shared, this.mode, closure, () =>
                    this.#attachMemberGraph(member, build, built),
                );
            }
            const image = await this.workspace.image(member, shared, this.mode, closure, () =>
                this.#image(member, build.manifest, built, shared),
            );
            // copy the graph onto a cached image's released root when an earlier unindexed call won the race
            if (isIndexed) {
                const root = (await this.#store.image(image)).root;
                if (root !== build.manifest && !(await this.#store.isIndexed(root))) {
                    await this.#store.copyGraph(build.manifest, root);
                }
            }

            return [member.name, { build, image }] as const;
        });

        // settle every build before refusing a failure
        const images = settleAll(imaged);
        await settleAll<unknown>([images, installed]);

        return new Map(await images);
    }

    /** Store every npm package the given members install, in the workspace's mode. */
    async #storeInstalled(members: readonly WorkspaceMember[]): Promise<void> {
        // open each npm dependency, then store their closures, ahead of the images that pin them
        const directories = new Set(members.flatMap((member) => [...member.npm.values()]));
        const opened = await Promise.all(
            [...directories].map((directory) => this.workspace.npm.open(directory)),
        );
        const closure = [...new Set(opened.flatMap((member) => member.closure()))];
        const { version } = this.workspace;
        const mode = version === undefined ? "development" : BuildMode.of(version);
        await this.workspace.npm.storeMany(closure, mode);
    }

    /** Attach a member's graph to its build, unless it has one. */
    async #attachMemberGraph(
        member: WorkspaceMember,
        build: DependencyBuild,
        members: ReadonlyMap<string, DependencyBuild>,
    ): Promise<void> {
        const memberPackage = await this.workspace.package(member.directory, this.mode);
        await memberPackage.attachGraph(build.manifest, members);
    }

    /** Read the versions the workspace's members were built at, by package name. */
    static #builtVersions(members: ReadonlyMap<string, DependencyBuild>): Record<string, Version> {
        return Object.fromEntries(
            [...members].map(([name, build]) => [name, Version.parse(build.package.version)]),
        );
    }

    /** Make an image of a member's build with every build it runs with. */
    #image(
        member: WorkspaceMember,
        root: Digest,
        members: ReadonlyMap<string, DependencyBuild>,
        shared: WorkspaceMemberOptions,
    ): Promise<Digest> {
        const attributes = { "destack.package.name": member.name };

        return this.#scope.span("destack.workspace.image", attributes, () =>
            this.#storeImage(member, root, members, shared),
        );
    }

    /** Store a member's image, linking each build to its requirements' builds. */
    async #storeImage(
        member: WorkspaceMember,
        build: Digest,
        stored: ReadonlyMap<string, DependencyBuild>,
        shared: WorkspaceMemberOptions,
    ): Promise<Digest> {
        // release the member's build and every member build it runs with
        const root = await this.#release(member, build, shared);
        const releases = await Promise.all(
            [...stored].map(async ([name, each]) => {
                const owner = found(this.#named, name);
                const manifest = await this.#release(owner, each.manifest, shared);

                return [name, { ...each, manifest }] as const;
            }),
        );
        const built = new Map(releases);

        // index the member's Destack builds by name
        const inputs = Object.entries(await this.#inputs(member, built));
        const destack = new Map(inputs.map(([name, dependency]) => [name, dependency.manifest]));

        // index the workspace members by build
        const members = new Map<Digest, WorkspaceMember>([[root, member]]);
        for (const each of this.#closureOf(member)) {
            members.set(found(built, each.name).manifest, each);
        }
        const released = await this.#releaseLinks();

        // leave the builtins to the host that runs the image, unless the image is a builtin's own
        const role = async (digest: Digest) => (await this.workspace.manifest(digest)).role;
        const isBuiltin = (await role(root)) === "builtin";
        const named = await Promise.all(
            [...destack].map(async ([name, digest]) =>
                (await role(digest)) === "builtin" ? [name] : [],
            ),
        );
        const builtins = new Set(isBuiltin ? [] : named.flat());

        // link each build from the root to its requirements' builds, npm packages in the root's mode
        const index = {
            destack,
            members,
            released,
            builtins,
            mode: BuildMode.of((await this.workspace.manifest(root)).package.version),
            installed: new Map<Digest, NpmCopy>(),
        };
        const builds = new Map<Digest, Readonly<Record<string, Digest>>>();
        const pending: Digest[] = [root];
        for (const digest of pending) {
            if (!builds.has(digest)) {
                const links = await this.#links(digest, index);
                builds.set(digest, links);
                pending.push(...Object.values(links));
            }
        }

        // resolve each member's missing peers from a build linking it
        const linking = new Map<Digest, Digest[]>();
        for (const [from, links] of builds) {
            for (const to of Object.values(links)) {
                linking.set(to, [...(linking.get(to) ?? []), from]);
            }
        }
        for (const digest of index.installed.keys()) {
            builds.set(digest, await this.#peers(digest, builds, linking.get(digest) ?? []));
        }

        // store the image with the builtins it leaves to its host
        const image = BuildImage.of(root, Object.fromEntries(builds), [...builtins]);

        return await this.#store.putImage(image);
    }

    /** Resolve a build's requirements, from its image for a release, else from its installs. */
    async #links(
        digest: Digest,
        index: {
            readonly destack: ReadonlyMap<string, Digest>;
            readonly members: ReadonlyMap<Digest, WorkspaceMember>;
            readonly released: Readonly<Record<Digest, Readonly<Record<string, Digest>>>>;
            readonly builtins: ReadonlySet<string>;
            readonly mode: BuildMode;
            readonly installed: Map<Digest, NpmCopy>;
        },
    ): Promise<Readonly<Record<string, Digest>>> {
        // find what the build is
        const release = index.released[digest];
        const npmPackage = index.installed.get(digest);
        const links: Record<string, Digest> = {};

        // link a release's build
        if (release !== undefined) {
            return release;
        }
        // link an npm package to what its build requires
        else if (npmPackage !== undefined) {
            const manifest = await this.workspace.manifest(digest);
            const peers = Object.values(manifest.outputs).flatMap((output) =>
                Object.keys(output.peers),
            );
            const names = new Set([...Object.keys(manifest.requires), ...peers]);
            for (const name of [...names].filter((each) => !index.builtins.has(each))) {
                const destack = index.destack.get(name);
                const dependency = npmPackage.dependencies.get(name);
                // link a Destack package to the member's build of it
                if (destack !== undefined) {
                    links[name] = destack;
                }
                // link an npm package to the unit it installs
                else if (dependency !== undefined) {
                    links[name] = await this.#installed(dependency, index);
                }
            }
        }
        // link a workspace member to its Destack builds and npm packages
        else {
            const member = present(index.members.get(digest), `the workspace member of ${digest}`);
            const required = Object.keys((await this.workspace.manifest(digest)).requires);
            for (const name of required.filter((each) => !index.builtins.has(each))) {
                const destack = index.destack.get(name);
                const directory = member.npm.get(name);
                // link a Destack package to the member's build of it
                if (destack !== undefined) {
                    links[name] = destack;
                }
                // link an npm package to the unit it installs
                else if (directory !== undefined) {
                    const dependency = await this.workspace.npm.open(directory);
                    links[name] = await this.#installed(dependency, index);
                }
            }
        }

        return links;
    }

    /** Link a member's missing peers to what a dependent links, or to the dependent itself. */
    async #peers(
        digest: Digest,
        builds: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>,
        dependents: readonly Digest[],
    ): Promise<Readonly<Record<string, Digest>>> {
        // find the member's missing peers
        const links = { ...builds.get(digest) };
        const manifest = await this.workspace.manifest(digest);
        const peers = Object.values(manifest.outputs).flatMap((output) =>
            Object.keys(output.peers),
        );
        for (const peer of peers.filter((each) => links[each] === undefined)) {
            // take the first dependent providing the peer
            for (const dependent of dependents) {
                const isPeer = (await this.workspace.manifest(dependent)).package.name === peer;
                const provided = isPeer ? dependent : builds.get(dependent)?.[peer];
                if (provided !== undefined && links[peer] === undefined) {
                    links[peer] = provided;
                }
            }
        }

        return links;
    }

    /** Store an npm package's build once in the image's mode, recording its member. */
    async #installed(
        npmPackage: NpmCopy,
        index: { readonly mode: BuildMode; readonly installed: Map<Digest, NpmCopy> },
    ): Promise<Digest> {
        const { manifest } = await this.workspace.npm.store(npmPackage, index.mode);
        index.installed.set(manifest, npmPackage);

        return manifest;
    }

    /** Evaluate the root's declarations from source. */
    async declarations(
        request: Omit<SourceOptions, "directory">,
    ): Promise<readonly DeclarationDescription[]> {
        // resolve members through the workspace and releases through their builds
        const dependencies = await this.#released(this.root);
        const links = await this.#releaseLinks();

        return await this.workspace.compilers.use(this.root.directory, (compiler) =>
            compiler.declarations({
                ...request,
                directory: this.root.directory,
                members: this.#closureOf(this.root).map((member) => member.name),
                dependencies,
                links,
                engine: BuildEngine.of(this.workspace.resolver),
            }),
        );
    }

    /** Index the root's modules and tests from source. */
    async index(
        request: Omit<SourceOptions, "directory">,
        declared: IndexedDeclarations,
    ): Promise<graph.Module[]> {
        return await this.workspace.compilers.use(this.root.directory, (compiler) =>
            this.#indexWith(this.root, request, declared, compiler),
        );
    }

    /** Index a member's modules and tests on an already-leased compiler. */
    async #indexWith(
        member: WorkspaceMember,
        request: Omit<SourceOptions, "directory">,
        declared: IndexedDeclarations,
        compiler: Compiler,
    ): Promise<graph.Module[]> {
        // resolve members through the workspace and releases through their builds
        const dependencies = await this.#released(member);
        const links = await this.#releaseLinks();

        return await compiler.index(
            {
                ...request,
                directory: member.directory,
                members: this.#closureOf(member).map((each) => each.name),
                dependencies,
                links,
                engine: BuildEngine.of(this.workspace.resolver),
            },
            declared,
        );
    }

    /** Index the root and attach its graph, unless it has one. */
    async attachGraph(
        manifest: Digest,
        members: ReadonlyMap<string, DependencyBuild>,
    ): Promise<void> {
        await this.#attachGraph(this.root, manifest, members);
    }

    /** Index a member and attach its graph, reusing a leased compiler when provided. */
    async #attachGraph(
        member: WorkspaceMember,
        manifest: Digest,
        members: ReadonlyMap<string, DependencyBuild>,
        compiler?: Compiler,
    ): Promise<void> {
        // leave a build with a graph
        const { store } = this.workspace.compilers;
        if (await store.isIndexed(manifest)) {
            return;
        }

        // read the build, its declarations and their relationships
        const reader = await store.contents(manifest);
        const declared = {
            declarations: [...(await reader.declarations()), ...(await reader.members())],
            relationships: await reader.relationships(),
        };

        // index the member at its build versions, for its first primary runtime
        const built = reader.manifest;
        const outputs = Object.values(built.outputs);
        const runtime = present(
            PRIMARY_RUNTIMES.find((each) => outputs.some((output) => output.runtime === each)),
            `a primary runtime ${member.name} ships`,
        );
        const version = Version.parse(BuildManifest.package(built).version);
        const versions = { ...WorkspacePackage.#builtVersions(members), [member.name]: version };
        const modules =
            compiler === undefined
                ? await this.workspace.compilers.use(member.directory, (leased) =>
                      this.#indexWith(member, { runtime, versions }, declared, leased),
                  )
                : await this.#indexWith(member, { runtime, versions }, declared, compiler);
        await store.attachGraph(manifest, modules);
    }

    /** Store every member before the root, answering the root's compile inputs. */
    async storeDependencies(
        shared: WorkspaceMemberOptions,
    ): Promise<Record<string, DependencyRelease>> {
        const stored = await this.#storeEach(shared, this.#dependencies);

        return await this.#inputs(this.root, stored);
    }

    /** The members before the root. */
    get #dependencies(): readonly WorkspaceMember[] {
        return this.members.filter((member) => member !== this.root);
    }

    /** Store some members after the members they require. */
    async #storeEach(
        shared: WorkspaceMemberOptions,
        members: readonly WorkspaceMember[],
    ): Promise<ReadonlyMap<string, DependencyBuild>> {
        // settle every member before refusing a failure
        const started = this.#startEach(shared, members);
        const built = await settleAll(
            [...started].map(async ([name, member]) => [name, await member] as const),
        );

        return new Map(built);
    }

    /** Start every member's build after its requirements' builds, once per workspace. */
    #startEach(
        shared: WorkspaceMemberOptions,
        members: readonly WorkspaceMember[],
        graph: WorkspaceGraphMode = "none",
    ): ReadonlyMap<string, Promise<DependencyBuild>> {
        // build every member once with all its outputs as the pool leases compilers
        const started = new Map<string, Promise<DependencyBuild>>();
        for (const member of members) {
            const isIndexed = graph === "all" || (graph === "root" && member === this.root);
            const isMapped = isIndexed && this.mode === "release";
            const build = this.workspace.build(member, this.mode, isMapped, async () => {
                const stored = await this.#storeMember(member, started, shared, isIndexed);
                await this.#store.use([stored.manifest]);

                return stored;
            });
            started.set(member.name, build);
        }

        return started;
    }

    /** Take a member's stored build, building it when missing. */
    async #storeMember(
        member: WorkspaceMember,
        builds: ReadonlyMap<string, Promise<DependencyBuild>>,
        shared: WorkspaceMemberOptions,
        isIndexed: boolean,
    ): Promise<DependencyBuild> {
        // wait for the builds of the members it requires
        const required = new Map<string, DependencyBuild>();
        for (const name of this.#closureOf(member).map((each) => each.name)) {
            required.set(name, await found(builds, name));
        }
        const dependencies = await this.#inputs(member, required);

        // take its stored build across every output, indexing on the same compiler lease when requested
        const every = outputsOf(member.packageJson);
        const options = await this.#options(
            member,
            {
                ...shared,
                outputs: every,
                ...(isIndexed && this.mode === "release" ? { isMapped: true } : {}),
            },
            dependencies,
        );
        const afterCompile = isIndexed
            ? (manifest: Digest, compiler: Compiler) =>
                  this.#attachGraph(member, manifest, required, compiler)
            : undefined;
        const manifest = await this.#build(member, options, afterCompile);

        return {
            kind: "destack",
            package: BuildManifest.package(await this.workspace.manifest(manifest)),
            manifest,
        };
    }

    /** Build a member's outputs, or take its build from the cache, in the member's span. */
    #build(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        afterCompile?: (manifest: Digest, compiler: Compiler) => Promise<void>,
    ): Promise<Digest> {
        // record the cache outcome on the span once known
        let cache: BuildCacheOutcome["cache"] | undefined;
        const answered = () =>
            cache === undefined ? {} : { "destack.workspace.build.cache": cache };

        return this.#scope.span(
            "destack.workspace.build",
            { "destack.package.name": member.name },
            async (span) => {
                // take the member's source snapshot captured when the package opened
                const snapshot = await this.#snapshotOf(member);
                const sources = snapshot.digest;

                // build workspace members without versions, which releases stamp
                const names = new Set(
                    [member, ...this.#closureOf(member)].map((each) => each.name),
                );
                const given = Object.entries(WorkspacePackage.#versionsOf(options)).filter(
                    ([name]) => !names.has(name),
                );
                const stamped = { ...options, versions: Object.fromEntries(given) };

                // read the declarations evaluated before over every output, else evaluate and compile on one compiler lease
                const evaluation = await this.#evaluationKey(member, options, sources);
                const known = await this.#store.cache.read(evaluation);
                let built: BuildCacheOutcome;
                if (known === undefined) {
                    built = await this.#use(member, async (compiler) => {
                        const { declarations, isRendering } = await this.#evaluate(
                            member,
                            stamped,
                            snapshot,
                            evaluation,
                            compiler,
                        );
                        const key = await this.#key(
                            member,
                            options,
                            sources,
                            declarations,
                            isRendering,
                        );

                        return await this.#store.cache.build(key, async () => {
                            const manifest = await this.#compile(
                                member,
                                stamped,
                                snapshot,
                                declarations,
                                compiler,
                            );
                            if (afterCompile !== undefined) {
                                await afterCompile(manifest, compiler);
                            }

                            return manifest;
                        });
                    });
                }
                // reuse the cached declarations, leasing a compiler only if the build itself misses
                else {
                    const { declarations, isRendering } = MemberEvaluation.parse(
                        JSON.parse(new TextDecoder().decode(known)),
                    );
                    const key = await this.#key(
                        member,
                        options,
                        sources,
                        declarations,
                        isRendering,
                    );
                    built = await this.#store.cache.build(key, () =>
                        this.#use(member, async (compiler) => {
                            const manifest = await this.#compile(
                                member,
                                stamped,
                                snapshot,
                                declarations,
                                compiler,
                            );
                            if (afterCompile !== undefined) {
                                await afterCompile(manifest, compiler);
                            }

                            return manifest;
                        }),
                    );
                }

                // record the cache outcome
                cache = built.cache;
                span.setAttributes(answered());

                return built.manifest;
            },
            { duration: { attributes: answered } },
        );
    }

    /** Release a member's build at its version, with the toolchain's version in its closure. */
    async #release(
        member: WorkspaceMember,
        build: Digest,
        shared: WorkspaceMemberOptions,
    ): Promise<Digest> {
        // take the version asked, else the engine's in development, else the workspace's,
        //  the mode deciding the bundles alone
        const { name: engine } = import.meta.destack.package;
        const { version: workspace } = this.workspace;
        const { packages, source } = this.workspace.resolver;
        const versionOf = (name: string) =>
            shared.versions?.[name] ?? (this.mode === "development" ? source : workspace);
        const asked = versionOf(member.name);
        // record the engine's version, the one asked when the closure builds it
        const owners = [member, ...this.#closureOf(member)];
        const released = owners
            .flatMap((owner) => owner.releases)
            .find((release) => release.name === engine);
        const isMember = owners.some((owner) => owner.name === engine);
        const destack = (isMember ? versionOf(engine) : released?.version) ?? source;

        // stamp each build at its target versions once across the workspace
        const key = `${build}\0${asked ?? ""}\0${destack}`;
        const stamped = await this.workspace.release(key, async () => {
            // resolve the stamped package version and write the released manifest once
            const versions = asked === undefined ? {} : { [member.name]: asked };
            const { files } = this.#store.environment;
            const resolver = new Resolver(files, { packages, source, versions });
            const { version } = (await readPackageJson(member.directory, resolver)).package;

            // require each engine package at the version built with or later
            const { requires } = await this.workspace.manifest(build);
            const isEngined = member.packageJson.engines["destack"] !== undefined;
            const ranges = mapValues<typeof requires, typeof requires>(requires, (range, name) =>
                isEngined && packages.has(name)
                    ? Version.narrow(range, this.workspace.resolver.version(name))
                    : range,
            );

            return await this.#store.release(build, { version, destack, requires: ranges });
        });

        // copy the graph and source maps onto a cached release when the source build carries them
        if (
            stamped !== build &&
            !(await this.#store.isIndexed(stamped)) &&
            (await this.#store.isIndexed(build))
        ) {
            await this.#store.copyGraph(build, stamped);
        }
        if (
            stamped !== build &&
            !(await this.#store.hasMaps(stamped)) &&
            (await this.#store.hasMaps(build))
        ) {
            await this.#store.copyMaps(build, stamped);
        }

        return stamped;
    }

    /** Read a member's source snapshot, capturing and caching it lazily on first build. */
    #snapshotOf(member: WorkspaceMember): Promise<CheckoutSnapshot> {
        // reuse the snapshot captured for this member on an earlier build step
        const known = this.#snapshots.get(member.directory);
        if (known !== undefined) {
            return known;
        }

        // snapshot from the workspace checkout once, clearing the cache entry if it fails
        const captured = (async () => {
            const checkout = await this.workspace.checkoutOf(member.directory);

            return await checkout.snapshot(member.directory, UNREAD_FILES);
        })().catch((error: unknown) => {
            this.#snapshots.delete(member.directory);
            throw error;
        });
        this.#snapshots.set(member.directory, captured);

        return captured;
    }

    /** Evaluate a member's declarations and keep them, refusing sources that changed. */
    async #evaluate(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        snapshot: CheckoutSnapshot,
        evaluation: Digest,
        compiler: Compiler,
    ): Promise<MemberEvaluation> {
        // evaluate them with the member's compiler
        const { declarations, isRendering } = await compiler.evaluate(options);
        await this.#requireSources(member, snapshot);

        // keep them for the next build of the same sources and dependency builds
        const evaluated = { declarations: [...declarations], isRendering };
        await this.#store.cache.write(
            evaluation,
            new TextEncoder().encode(JSON.stringify(evaluated)),
        );

        return evaluated;
    }

    /** Compile a member, refusing sources that changed. */
    async #compile(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        snapshot: CheckoutSnapshot,
        declarations: readonly DeclarationExport[],
        compiler: Compiler,
    ): Promise<Digest> {
        // compile it with the member's compiler
        const compiled = await compiler.build(options, declarations);
        const manifest = await compiled.build.digest();
        await this.#requireSources(member, snapshot);

        return manifest;
    }

    /** Refuse a member whose sources changed since they were snapshotted. */
    async #requireSources(member: WorkspaceMember, snapshot: CheckoutSnapshot): Promise<void> {
        // check filesystem stamps first, spawning git only when a file or directory changed
        const checkout = await this.workspace.checkoutOf(member.directory);
        if (await checkout.isUnchanged(snapshot)) {
            return;
        }
        const listed = await Checkout.list(member.directory, this.#store.environment, "directory");
        if ((await listed.identify(member.directory, UNREAD_FILES)) !== snapshot.digest) {
            throw BuildError.of(
                "SOURCE_CONFLICT",
                `cannot build '${member.name}': changed while it built`,
            );
        }
    }

    /** List the members a member requires, and theirs, each once. */
    #closureOf(member: WorkspaceMember): WorkspaceMember[] {
        // walk the requirements once each
        const closure = new Map<string, WorkspaceMember>();
        const pending = [...member.requires];
        for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
            if (!closure.has(name)) {
                const required = found(this.#named, name);
                closure.set(name, required);
                pending.push(...required.requires);
            }
        }

        return [...closure.values()];
    }

    /** Read the root builds a member compiles against. */
    async #inputs(
        member: WorkspaceMember,
        stored: ReadonlyMap<string, DependencyBuild>,
    ): Promise<Record<string, DependencyRelease>> {
        // take the releases, then each required member's build
        const inputs = await this.#released(member);
        for (const each of this.#closureOf(member)) {
            inputs[each.name] = found(stored, each.name);
        }

        return inputs;
    }

    /** Read the builds a member links from outside: the host's builtins and its releases. */
    async #released(member: WorkspaceMember): Promise<Record<string, DependencyRelease>> {
        // take the host's builtins, then each required release's root
        const releases = await this.#resolvedReleases();
        const inputs: Record<string, DependencyRelease> = {};
        for (const [name, release] of releases) {
            if (release.source === "host") {
                inputs[name] = release.root;
            }
        }
        for (const owner of [member, ...this.#closureOf(member)]) {
            for (const release of owner.releases) {
                inputs[release.name] = found(releases, release.name).root;
            }
        }

        return inputs;
    }

    /** List the npm releases of a member's npm dependencies once per member. */
    #npmReleases(member: WorkspaceMember): Promise<readonly string[]> {
        // reuse the member's resolved npm release list across evaluation and build keys
        let listing = this.#npmReleaseLists.get(member.directory);
        if (listing === undefined) {
            listing = (async () => {
                // open all direct npm dependencies in parallel and collect their closures
                const opened = await Promise.all(
                    [...member.npm.values()].map((directory) => this.workspace.npm.open(directory)),
                );
                const releases = new Set<string>();
                for (const root of opened) {
                    for (const each of root.closure()) {
                        const { package: released, integrity } = each.release;
                        releases.add(`${released.name}@${released.version} ${integrity}`);
                    }
                }

                return [...releases].toSorted();
            })().catch((error: unknown) => {
                this.#npmReleaseLists.delete(member.directory);
                throw error;
            });
            this.#npmReleaseLists.set(member.directory, listing);
        }

        return listing;
    }

    /** Read the versions a member compiles its packages at. */
    static #versionsOf(options: PackageBuildOptions): Record<string, Version> {
        const built = Object.entries(options.dependencies).flatMap(([name, dependency]) =>
            dependency.kind === "destack"
                ? [[name, Version.parse(dependency.package.version)] as const]
                : [],
        );

        return { ...Object.fromEntries(built), ...options.versions };
    }

    /** Take a member's build options. */
    async #options(
        member: WorkspaceMember,
        request: WorkspaceBuildOptions,
        dependencies: Record<string, DependencyRelease>,
    ): Promise<PackageBuildOptions> {
        // stamp the member at the workspace's version unless one is given
        const { version } = this.workspace;
        const versions = {
            ...(version === undefined ? {} : { [member.name]: version }),
            ...request.versions,
        };

        return {
            ...request,
            versions,
            mode: this.mode,
            members: this.#closureOf(member).map((each) => each.name),
            directory: member.directory,
            dependencies,
            links: await this.#releaseLinks(),
            engine: BuildEngine.of(this.workspace.resolver),
        };
    }

    /** Read the links of every release's image by build. */
    async #releaseLinks(): Promise<Readonly<Record<Digest, Readonly<Record<string, Digest>>>>> {
        const releases = [...(await this.#resolvedReleases()).values()];

        return Object.fromEntries(releases.flatMap(({ image }) => Object.entries(image.builds)));
    }

    /** Key a member's build by its sources and dependency interfaces, or contents if it renders. */
    async #key(
        member: WorkspaceMember,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
        declarations: readonly DeclarationExport[],
        isRendering: boolean,
    ): Promise<Digest> {
        // read each dependency's content for a build whose pages run their code, else its interface
        const interfaces = await Promise.all(
            Object.entries(options.dependencies).map(
                async ([name, dependency]) =>
                    [
                        name,
                        isRendering
                            ? await this.#store.content(dependency.manifest)
                            : (await this.workspace.manifest(dependency.manifest)).interface,
                    ] as const,
            ),
        );

        return await Digest.json(
            {
                kind: "member",
                ...(await this.#sources(member, options, checkout)),
                ...(options.isMapped === true ? { isMapped: true } : {}),
                interfaces: Object.fromEntries(interfaces),
                declarations: await Digest.json(declarations, this.#store.environment.crypto),
            },
            this.#store.environment.crypto,
        );
    }

    /** Key a member's evaluation by its sources, directory and dependency builds. */
    async #evaluationKey(
        member: WorkspaceMember,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
    ): Promise<Digest> {
        // key it by every dependency's content, the same across its releases
        const dependencies = await Promise.all(
            Object.entries(options.dependencies).map(
                async ([name, dependency]) =>
                    [name, await this.#store.content(dependency.manifest)] as const,
            ),
        );

        return await Digest.json(
            {
                kind: "evaluation",
                ...(await this.#sources(member, options, checkout)),
                directory: member.directory,
                dependencies: Object.fromEntries(dependencies),
            },
            this.#store.environment.crypto,
        );
    }

    /** Read a member's own build inputs. */
    async #sources(
        member: WorkspaceMember,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
    ): Promise<Record<string, unknown>> {
        return {
            toolchain: this.workspace.toolchain,
            conversion: this.workspace.npm.conversion,
            checkout,
            outputs: options.outputs,
            mode: options.mode,
            ...(options.scenarios === undefined ? {} : { scenarios: options.scenarios }),
            npm: await this.#npmReleases(member),
        };
    }

    /** Run work with a member's compiler. */
    async #use<Result>(
        member: WorkspaceMember,
        work: (compiler: Compiler) => Promise<Result>,
    ): Promise<Result> {
        return await this.workspace.compilers
            .use(member.directory, work)
            .catch((cause: unknown) => {
                // keep a declared failure as it is
                if (DomainError.is(cause)) {
                    throw cause;
                }
                // report any other failure as the member's fault
                else {
                    throw BuildError.of("INVARIANT_BROKEN", `building '${member.name}' failed`, {
                        cause,
                    });
                }
            });
    }
}

/** Settle every started job, then refuse the first failure. */
async function settleAll<Value>(started: readonly Promise<Value>[]): Promise<Value[]> {
    // wait for every job, then take the first failure
    const settled = await Promise.allSettled(started);
    const failed = settled.find((result) => result.status === "rejected");
    if (failed !== undefined) {
        throw failed.reason;
    }

    return settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}
