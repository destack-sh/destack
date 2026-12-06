import type { IndexedDeclarations } from "../build/message.ts";
import { DeclarationExport } from "../declaration/evaluation.ts";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import type { BunLockfile } from "@destack/check/bun";
import { DomainError } from "@destack/error";
import {
    type DeclarationDescription,
    type DependencyRelease,
    type PackageVersion,
    Definition,
    PackageJson,
    PackageName,
    type graph,
} from "@destack/package";
import { type BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { PackageLocator } from "@destack/package/locator";
import { BuildMode } from "@destack/package/build";
import { PRIMARY_RUNTIMES } from "@destack/package/runtime";
import { Digest, found, nth, Ordinal, present, schema, Version } from "@destack/schema";
import { NpmInstallation, type NpmCopy } from "./npm.ts";
import { outputsOf, type PackageBuildOptions } from "../build/build.ts";
import type { Compiler } from "../build/compiler.ts";
import type { CompilerPool } from "../build/pool.ts";
import { BuildError } from "../error/index.ts";
import {
    readLockedReleases,
    readLockfileMaybe,
    readPackageJson,
    type SourceOptions,
} from "../source/index.ts";
import { BuildStore } from "../store/index.ts";
import type { BuildCacheOutcome } from "../cache/index.ts";
import type { LocalBuildStore } from "../store/local.ts";
import { BuildLink } from "../compile/link.ts";
import { type DependencyBuild, NODE_MODULES } from "./tree.ts";
import type {} from "@destack/package/import-meta";
import { TelemetryScope } from "@destack/telemetry";
import { Checkout } from "@destack/check/workspace";

/** The name and dependency groups of a package.json that an install resolves. */
const DeclaredPackage = schema.looseObject({
    name: schema.string(),
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    devDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    optionalDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The lockfile Bun writes at a workspace's root. */
const LOCKFILE = "bun.lock";

/** The bunfig Bun reads from its configuration directory. */
const GLOBAL_BUNFIG = ".bunfig.toml";

/** The registry a building machine resolves Destack packages from. */
export interface WorkspaceRegistry {
    /** The universe's npm address, such as `https://destack.app/.npm/universe-…/`. */
    readonly url: string;
    /** The builtins' scopes it serves. */
    readonly scopes: readonly string[];
    /** The bearer token its npm mirror admits this machine's installs with. */
    readonly token: string;
}

/** The files no build reads: test modules, the tests folder and recipes. */
const UNREAD_FILES = [/(?:^|\/)[^/]*\.test\.[^/]+$/u, /^tests\//u, /(?:^|\/)justfile$/u];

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

/** The options of a build of a workspace's root. */
export type WorkspaceBuildOptions = Omit<
    PackageBuildOptions,
    "directory" | "dependencies" | "links"
> & {
    /** Whether every member builds unreleased source. */
    readonly isUnreleased?: boolean;
};

/** The options a workspace's members share. */
export type WorkspaceMemberOptions = Pick<
    WorkspaceBuildOptions,
    "signal" | "timeout" | "versions" | "isUnreleased"
>;

/** The compilers a workspace builds with, and their store. */
export type WorkspaceCompilers = Pick<
    CompilerPool,
    "store" | "fingerprint" | "use" | "pin" | "installation"
>;

/** Find a release outside the workspace and store its image, answering the image's digest. */
export type ReleaseResolver = (dependency: PackageVersion) => Promise<Digest>;

/** A release the workspace requires. */
export interface WorkspaceRelease {
    /** The release's image. */
    readonly image: BuildImage;
    /** The release's root build. */
    readonly root: DependencyRelease;
    /** Where the release comes from: the host as a builtin, or the resolver. */
    readonly source: "host" | "resolver";
}

/** The members a build compiles from source: all, or the publishing account's. */
export type WorkspaceSelection = "all" | "account";

/** The options of a workspace. */
export interface WorkspaceOptions {
    /** Find the releases the members require from outside the workspace. */
    readonly resolver?: ReleaseResolver;
    /** Which members a build compiles from source, all by default. */
    readonly selection?: WorkspaceSelection;
    /** The images of the builtins the host provides, none by default. */
    readonly host?: readonly BuildImage[];
    /** The version every member is stamped at. */
    readonly version?: Version;
    /** The directories of packages outside the checkout by name, as in `go.work`. */
    readonly links?: Readonly<Record<string, string>>;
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
    /** Find the releases the members require from outside the workspace. */
    readonly resolver: ReleaseResolver | undefined;
    /** The images of the builtins the host provides. */
    readonly host: readonly BuildImage[];
    /** The version every member is stamped at, absent where each build gives its own. */
    readonly version: Version | undefined;
    /** The directories of packages taken from outside the checkout, by name. */
    readonly links: Readonly<Record<string, string>>;
    /** The real directories of the workspace's members. */
    readonly #directories: ReadonlySet<string>;
    /** Which members compile from source. */
    readonly #selection: WorkspaceSelection;
    /** The members visited so far, by account and directory. */
    readonly #members = new Map<string, Map<string, WorkspaceMember>>();
    /** Each member's stored build, by options. */
    readonly #builds = new Map<WorkspaceMember, Map<string, Promise<DependencyBuild>>>();
    /** Each member's image, by options. */
    readonly #images = new Map<WorkspaceMember, Map<string, Promise<Digest>>>();
    /** Each member's attached graph, by options. */
    readonly #graphs = new Map<WorkspaceMember, Map<string, Promise<void>>>();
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
        this.resolver = options.resolver;
        this.host = options.host ?? [];
        this.version = options.version;
        this.links = options.links ?? {};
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

    /** Install a directory's dependencies, answering the lockfile. */
    static async install(
        directory: string,
        environment: Environment<"files" | "process">,
        options: {
            readonly isFrozen: boolean;
            readonly signal: AbortSignal;
            /** The registry of Destack scopes, undefined where the workspace links them. */
            readonly registry: WorkspaceRegistry | undefined;
        },
    ): Promise<string | undefined> {
        // install at the lockfile's workspace, else at the directory
        const { files, process } = environment;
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
        const { name } = DeclaredPackage.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );

        // resolve the Destack scopes in the registry's universe, which pins them by image
        const { registry } = options;
        const scopes =
            registry === undefined ? [] : await Workspace.#scopes(root, name, registry, files);
        const dependencies =
            lockfile === undefined ? [] : await Workspace.#dependencies(lockfile, files);
        const scoped = dependencies.filter((dependency) =>
            scopes.some((scope) => dependency.startsWith(`${scope}/`)),
        );
        if (options.isFrozen && lockfile !== undefined && scoped.length > 0) {
            Workspace.#requireLocked(lockfile, dependencies, scoped);
        }

        // resolve anew from a lock of another universe, whose pins this registry does not serve
        const isForeign =
            lockfile !== undefined &&
            registry !== undefined &&
            Workspace.#isForeign(lockfile, registry);
        const install = [process.executable, "install", "--ignore-scripts"];
        let command: string[];
        if (isForeign) {
            await files.remove(join(root, LOCKFILE));
            command = install;
        }
        // update Destack packages from the registry's current listings, with the lock's npm pins
        else if (scoped.length > 0) {
            command = [process.executable, "update", ...scoped, "--no-save", "--ignore-scripts"];
        }
        // install by the lock, from the cache where it can
        else {
            command = [
                ...install,
                ...(options.isFrozen ? ["--frozen-lockfile", "--prefer-offline"] : []),
            ];
        }

        // send resolutions to the registry, else install by the lock, which records its own sources
        const isResolving = lockfile === undefined || isForeign || scoped.length > 0;
        const configuration =
            registry === undefined || !isResolving
                ? undefined
                : await Workspace.#configure(registry, scopes, files);
        const variables = {
            ...process.variables,
            BUN_BE_BUN: "1",
            ...(configuration === undefined ? {} : { XDG_CONFIG_HOME: configuration }),
        };
        let ran: Awaited<ReturnType<typeof process.run>>;
        try {
            ran = await process.run(command, {
                workingDirectory: root,
                variables,
                signal: options.signal,
            });
        } finally {
            if (configuration !== undefined) {
                await files.remove(configuration, { recursive: true, force: true });
            }
        }
        const { code, stderr } = ran;

        // fail with Bun's message
        options.signal.throwIfAborted();
        if (code !== 0) {
            const message = new TextDecoder().decode(stderr).trim();
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependencies of '${name}' are invalid: bun install exited with status ${code}: ${message}`,
            );
        }

        // answer the lockfile, none without dependencies
        const written = join(root, LOCKFILE);

        return (await files.exists(written)) ? written : undefined;
    }

    /** Read the Destack scopes a workspace resolves from a registry. */
    static async #scopes(
        root: string,
        name: string,
        registry: WorkspaceRegistry,
        files: FileSystem,
    ): Promise<string[]> {
        // collect the builtins', own and declared scopes
        const definition = join(root, "destack.json");
        const declared = (await files.exists(definition))
            ? (Definition.package(Definition.read(await files.readTextFile(definition), definition))
                  ?.scopes ?? [])
            : [];
        const own = PackageName.safeParse(name).success
            ? [`@${PackageName.split(name).handle}`]
            : [];

        return [...new Set([...registry.scopes, ...own, ...declared])].toSorted();
    }

    /** Write a bunfig that sends Destack scopes to a registry, and the rest to its npm mirror. */
    static async #configure(
        registry: WorkspaceRegistry,
        scopes: readonly string[],
        files: FileSystem,
    ): Promise<string> {
        // write the npm mirror and the scopes into a bunfig
        const directory = await files.makeTemporaryDirectory("destack-registry-");
        const lines = scopes.map((scope) => `"${scope}" = { url = "${registry.url}" }`);
        await files.writeTextFile(
            join(directory, GLOBAL_BUNFIG),
            [
                "[install]",
                `registry = { url = "${registry.url}npmjs/", token = "${registry.token}" }`,
                "",
                "[install.scopes]",
                ...lines,
                "",
            ].join("\n"),
        );

        return directory;
    }

    /** Tell whether a lock resolved any package at an address outside a registry. */
    static #isForeign(lockfile: BunLockfile, registry: WorkspaceRegistry): boolean {
        return Object.values(lockfile.packages).some(
            ([, address]) =>
                address?.startsWith("http") === true && !address.startsWith(registry.url),
        );
    }

    /** Read the names each member of a locked workspace declares, less the members themselves. */
    static async #dependencies(lockfile: BunLockfile, files: FileSystem): Promise<string[]> {
        const declared = await Promise.all(
            Object.keys(lockfile.workspaces).map(async (member) => {
                const path = join(lockfile.directory, member, "package.json");
                const manifest = DeclaredPackage.parse(JSON.parse(await files.readTextFile(path)));

                return [
                    ...Object.keys(manifest.dependencies ?? {}),
                    ...Object.keys(manifest.devDependencies ?? {}),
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

        // read the toolchain, checkout and locked npm releases
        const toolchain = await compilers.fingerprint.digest();
        const checkout = await Checkout.list(workspace, environment);
        const locked = lockfile === undefined ? {} : readLockedReleases(lockfile);
        const conversion = await compilers.fingerprint.conversion();
        const npm = compilers.installation(locked, conversion);

        return new Workspace(
            directory,
            compilers,
            { toolchain, checkout, npm, directories: members },
            options,
        );
    }

    /** Read a package with the members it requires. */
    async package(directory: string = this.directory): Promise<WorkspacePackage> {
        // select the members to compile
        const { files } = this.compilers.store.environment;
        const root = await files.realPath(directory);
        const account = PackageName.split((await readPackageJson(root, files)).package.name).handle;
        const scope = this.#selection === "all" ? "" : account;
        const compiled = (name: string) =>
            this.#selection === "all" || PackageName.split(name).handle === account;

        // walk the members it requires
        let members = this.#members.get(scope);
        if (members === undefined) {
            members = new Map();
            this.#members.set(scope, members);
        }
        const locator = new PackageLocator(files, import.meta.destack.package.version);
        const walk = {
            locator,
            links: this.links,
            files,
            directories: this.#directories,
            compiled,
            members,
            visiting: new Set<string>(),
        };
        const visited = await Workspace.#visit(root, walk);

        return new WorkspacePackage(Workspace.#ordered(visited, members), this);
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

    /** Take a member's stored build once per options. */
    build(
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        closure: readonly string[],
        start: () => Promise<DependencyBuild>,
    ): Promise<DependencyBuild> {
        return Workspace.#once(this.#builds, member, shared, closure, start);
    }

    /** Attach a member's graph once per options. */
    graph(
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        closure: readonly string[],
        start: () => Promise<void>,
    ): Promise<void> {
        return Workspace.#once(this.#graphs, member, shared, closure, start);
    }

    /** Take a member's image once per options. */
    image(
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        closure: readonly string[],
        start: () => Promise<Digest>,
    ): Promise<Digest> {
        return Workspace.#once(this.#images, member, shared, closure, start);
    }

    /** Take a member's value once per options. */
    static #once<Value>(
        started: Map<WorkspaceMember, Map<string, Promise<Value>>>,
        member: WorkspaceMember,
        shared: WorkspaceMemberOptions,
        closure: readonly string[],
        start: () => Promise<Value>,
    ): Promise<Value> {
        // key by the closure's versions and stamping
        const names = new Set([member.name, ...closure]);
        const versions = Object.entries(shared.versions ?? {})
            .filter(([name]) => names.has(name))
            .toSorted(([left], [right]) => Ordinal.compare(left, right));
        const shaping = JSON.stringify({
            versions,
            isUnreleased: shared.isUnreleased ?? false,
        });

        // start it once
        let byOptions = started.get(member);
        if (byOptions === undefined) {
            byOptions = new Map();
            started.set(member, byOptions);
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
    static async #visit(
        from: string,
        walk: {
            readonly locator: PackageLocator;
            readonly links: Readonly<Record<string, string>>;
            readonly files: FileSystem;
            readonly directories: ReadonlySet<string>;
            readonly compiled: (name: string) => boolean;
            readonly members: Map<string, WorkspaceMember>;
            readonly visiting: Set<string>;
        },
    ): Promise<WorkspaceMember> {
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
        const packageJson = await readPackageJson(from, walk.files);
        const name = packageJson.package.name;

        // sort each dependency into members, releases and npm packages
        const listed = packageJson.definition.extensions ?? [];
        const requires: string[] = [];
        const releases: PackageVersion[] = [];
        const npm = new Map<string, string>();
        for (const dependency of new Set([
            ...PackageJson.runtimeDependencies(packageJson),
            ...listed,
        ])) {
            // find the dependency's directory
            const installed =
                walk.links[dependency] ?? (await walk.locator.directory(dependency, from));
            const resolved =
                installed === undefined ? undefined : await walk.files.realPath(installed);
            const isOptional =
                !listed.includes(dependency) && PackageJson.isOptional(packageJson, dependency);
            const isDestack =
                resolved !== undefined && (await walk.files.exists(join(resolved, "destack.json")));
            const isLinked =
                isDestack && resolved !== undefined && !resolved.split(sep).includes(NODE_MODULES);
            const isMember =
                resolved !== undefined &&
                (walk.directories.has(resolved) || isLinked) &&
                (!isDestack || walk.compiled(dependency));
            // refuse a missing dependency
            if (resolved === undefined && !isOptional) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `dependency '${dependency}' of '${name}' is invalid: missing`,
                );
            }
            // take a Destack member, compiled from its source
            else if (resolved !== undefined && isMember && isDestack) {
                requires.push((await Workspace.#visit(resolved, walk)).name);
            }
            // take a Destack package from outside the workspace as a release
            else if (resolved !== undefined && !isMember && isDestack) {
                releases.push((await readPackageJson(resolved, walk.files)).package);
            }
            // take an npm package from outside the workspace
            else if (resolved !== undefined && !isMember && !isDestack) {
                npm.set(dependency, resolved);
            }
        }
        const visited = { name, directory: from, packageJson, requires, releases, npm };
        walk.members.set(from, visited);

        return visited;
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
    /** The package's workspace. */
    readonly workspace: Workspace;
    /** The members, by package name. */
    readonly #named: ReadonlyMap<string, WorkspaceMember>;
    /** The releases the members require, resolved on first use. */
    #releases: Promise<ReadonlyMap<string, WorkspaceRelease>> | undefined;
    /** The spans and durations of the members' builds and images. */
    readonly #scope: TelemetryScope;

    /** Store a closure's members in build order. */
    constructor(members: readonly WorkspaceMember[], workspace: Workspace) {
        // store the members, the package and its workspace
        this.members = members;
        this.root = nth(members, members.length - 1);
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

    /** Resolve each required release and host builtin to its image. */
    async #resolveReleases(): Promise<ReadonlyMap<string, WorkspaceRelease>> {
        // take the host's builtins
        const releases = new Map<string, WorkspaceRelease>();
        const versions = new Map<string, string>();
        for (const image of this.workspace.host) {
            const { name, version } = (await this.workspace.manifest(image.root)).package;
            const root = present((await this.#store.entriesOf(image))[name], `the root of ${name}`);
            releases.set(name, { image, root, source: "host" });
            versions.set(name, version);
        }

        // refuse a host builtin outside a member's range or tag
        for (const member of this.members) {
            const ranges = PackageJson.ranges(member.packageJson);
            for (const release of member.releases) {
                const version = versions.get(release.name);
                const range = ranges[release.name] ?? "*";
                if (version !== undefined && !Version.meets(version, range)) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `dependency '${release.name}' of '${member.name}' is invalid: requires '${range}' and the host provides '${version}'`,
                    );
                }
            }
        }

        // refuse other releases without a resolver
        const resolver = this.workspace.resolver;
        const required = new Map(
            this.members
                .flatMap((member) => member.releases)
                .filter((each) => !releases.has(each.name))
                .map((each) => [each.name, each] as const),
        );
        if (required.size > 0 && resolver === undefined) {
            const names = [...required.keys()].toSorted().join(", ");
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `workspace is invalid: missing release resolver for Destack packages '${names}'`,
            );
        }

        // resolve each other release to its image and root build
        for (const dependency of required.values()) {
            const image = await this.#store.image(
                await present(resolver, "the release resolver")(dependency),
            );
            const entries = await this.#store.entriesOf(image);
            const root = present(entries[dependency.name], `the root of ${dependency.name}`);
            releases.set(dependency.name, { image, root, source: "resolver" });
        }

        return releases;
    }

    /** The store the workspace's members build into. */
    get #store(): LocalBuildStore {
        return this.workspace.compilers.store;
    }

    /** Build the root with the given outputs. */
    async build(request: WorkspaceBuildOptions): Promise<BuildReader> {
        // build the dependencies
        const { signal, timeout, versions, isUnreleased = false, ...given } = request;
        const shared = {
            ...(signal === undefined ? {} : { signal }),
            ...(timeout === undefined ? {} : { timeout }),
            ...(versions === undefined ? {} : { versions }),
        };
        const stored = await this.#storeEach({ ...shared, isUnreleased }, this.#dependencies);

        // take the root's stored build with the given outputs
        const dependencies = await this.#inputs(this.root, stored);
        const options = await this.#options(this.root, { ...shared, ...given }, dependencies);
        const manifest = await this.#cachedPut(this.root, options, isUnreleased);
        await this.#store.rootDirectory(this.root.directory, new Set([manifest]));

        return await this.#store.contents(manifest);
    }

    /** Serve the root live from its compiler, its dependencies built first. */
    async serve(request: { readonly isUnreleased: boolean }): Promise<DevelopmentServer> {
        // build the dependencies, then take the root's build options
        const stored = await this.#storeEach(request, this.#dependencies);
        const dependencies = await this.#inputs(this.root, stored);
        const outputs = outputsOf(this.root.packageJson);
        const options = await this.#options(this.root, { outputs }, dependencies);

        // start the server on the package's compiler, kept warm for it until the server stops
        const { directory } = this.root;
        const { compilers } = this.workspace;
        const pinned = await compilers.pin(directory, (compiler) => compiler.serve(options));

        return new DevelopmentServer(pinned.result, compilers, options, pinned.release);
    }

    /** Make an image of the root's build with every build it runs with. */
    async image(root: Digest, shared: WorkspaceMemberOptions = {}): Promise<Digest> {
        // build the members it runs with and attach their graphs
        const members = await this.#storeEach(shared, this.#dependencies);
        await Promise.all([
            this.attachGraph(root, members),
            ...this.#dependencies.map((member) =>
                this.#attachMemberGraph(member, found(members, member.name), members),
            ),
        ]);

        return await this.#image(this.root, root, members, shared);
    }

    /** Link an app's image with its builtins inlined, leaving other roles' images as they are. */
    async link(image: Digest, builtins: ReadonlyMap<string, BuildImage>): Promise<Digest> {
        // leave builtins and libraries unlinked
        const { role } = await this.workspace.manifest((await this.#store.image(image)).root);
        if (role !== "app") {
            return image;
        }

        return await BuildLink.link(image, this.#store, builtins);
    }

    /** Build an image of every member by name, linking apps. */
    async images(
        shared: WorkspaceMemberOptions,
    ): Promise<ReadonlyMap<string, { readonly build: DependencyBuild; readonly image: Digest }>> {
        // start every member's build and store the npm packages
        const started = this.#startEach(shared, this.members);
        const installed = this.#storeInstalled();

        // make each member's image once its closure is built
        const imaged = this.members.map(async (member) => {
            // wait for the member's build and its closure's
            const built = new Map<string, DependencyBuild>();
            for (const each of [member, ...this.#closureOf(member)]) {
                built.set(each.name, await found(started, each.name));
            }

            // attach its graph, then make its image
            const build = found(built, member.name);
            const closure = this.#closureOf(member).map((each) => each.name);
            await this.workspace.graph(member, shared, closure, () =>
                this.#attachMemberGraph(member, build, built),
            );
            const image = await this.workspace.image(member, shared, closure, () =>
                this.#image(member, build.manifest, built, shared),
            );

            return [member.name, { build, image }] as const;
        });

        // settle every build before refusing a failure
        const images = settleAll(imaged);
        await settleAll<unknown>([images, installed]);
        const made = new Map(await images);

        // link each app with its closure's builtins and the host's
        const hosted = await this.hosted();
        const linked = await Promise.all(
            this.members.map(async (member) => {
                // leave a builtin's and a library's image as it is
                const { build, image } = found(made, member.name);
                if ((await this.workspace.manifest(build.manifest)).role !== "app") {
                    return [member.name, { build, image }] as const;
                }

                // collect the builtin images the app runs with
                const builtins = new Map(hosted);
                for (const each of this.#closureOf(member)) {
                    const required = found(made, each.name);
                    if (
                        (await this.workspace.manifest(required.build.manifest)).role === "builtin"
                    ) {
                        builtins.set(each.name, await this.#store.image(required.image));
                    }
                }

                return [member.name, { build, image: await this.link(image, builtins) }] as const;
            }),
        );

        return new Map(linked);
    }

    /** Read the host's builtin images by package name. */
    async hosted(): Promise<Map<string, BuildImage>> {
        return new Map(
            await Promise.all(
                this.workspace.host.map(
                    async (each) =>
                        [(await this.workspace.manifest(each.root)).package.name, each] as const,
                ),
            ),
        );
    }

    /** Store every npm package the members install once, in the mode of the workspace's version. */
    async #storeInstalled(): Promise<void> {
        // open each npm dependency, then store their closures, ahead of the images that pin them
        const directories = new Set(this.members.flatMap((member) => [...member.npm.values()]));
        const opened = await Promise.all(
            [...directories].map((directory) => this.workspace.npm.open(directory)),
        );
        const closure = new Set(opened.flatMap((member) => member.closure()));
        const { version } = this.workspace;
        const mode = version === undefined ? "development" : BuildMode.of(version);
        await settleAll([...closure].map((member) => this.workspace.npm.store(member, mode)));
    }

    /** Attach a member's graph to its build, unless it has one. */
    async #attachMemberGraph(
        member: WorkspaceMember,
        build: DependencyBuild,
        members: ReadonlyMap<string, DependencyBuild>,
    ): Promise<void> {
        const memberPackage = await this.workspace.package(member.directory);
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

        // index the member's Destack builds apart from builtins
        const destack = new Map<string, Digest>();
        const builtins = new Set<string>();
        for (const [name, dependency] of Object.entries(await this.#inputs(member, built))) {
            if ((await this.workspace.manifest(dependency.manifest)).role === "builtin") {
                builtins.add(name);
            } else {
                destack.set(name, dependency.manifest);
            }
        }

        // index the workspace members by build
        const members = new Map<Digest, WorkspaceMember>([[root, member]]);
        for (const each of this.#closureOf(member)) {
            members.set(found(built, each.name).manifest, each);
        }
        const released = await this.#releaseLinks();

        // link each build from the root to its requirements' builds, npm packages in the root's mode
        const index = {
            destack,
            builtins,
            members,
            released,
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

        return await this.#store.putImage(BuildImage.of(root, Object.fromEntries(builds)));
    }

    /** Resolve a build's requirements, from its image for a release, else from its installs. */
    async #links(
        digest: Digest,
        index: {
            readonly destack: ReadonlyMap<string, Digest>;
            readonly builtins: ReadonlySet<string>;
            readonly members: ReadonlyMap<Digest, WorkspaceMember>;
            readonly released: Readonly<Record<Digest, Readonly<Record<string, Digest>>>>;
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
            for (const name of new Set([...Object.keys(manifest.requires), ...peers])) {
                const dependency = npmPackage.dependencies.get(name);
                if (dependency !== undefined && !index.builtins.has(name)) {
                    links[name] = await this.#installed(dependency, index);
                }
            }
        }
        // link a workspace member to its Destack builds and npm packages
        else {
            const member = present(index.members.get(digest), `the workspace member of ${digest}`);
            const required = Object.keys((await this.workspace.manifest(digest)).requires);
            for (const name of required.filter((each) => !index.builtins.has(each))) {
                const directory = member.npm.get(name);
                const destack = index.destack.get(name);
                if (destack !== undefined) {
                    links[name] = destack;
                } else if (directory !== undefined) {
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
        const dependencies = await this.#releaseRoots(this.root);
        const links = await this.#releaseLinks();

        return await this.workspace.compilers.use(this.root.directory, (compiler) =>
            compiler.declarations({
                ...request,
                directory: this.root.directory,
                members: this.#closureOf(this.root).map((member) => member.name),
                dependencies,
                links,
            }),
        );
    }

    /** Index the root's modules and tests from source. */
    async index(
        request: Omit<SourceOptions, "directory">,
        declared: IndexedDeclarations,
    ): Promise<graph.Module[]> {
        // resolve members through the workspace and releases through their builds
        const dependencies = await this.#releaseRoots(this.root);
        const links = await this.#releaseLinks();

        return await this.workspace.compilers.use(this.root.directory, (compiler) =>
            compiler.index(
                {
                    ...request,
                    directory: this.root.directory,
                    members: this.#closureOf(this.root).map((member) => member.name),
                    dependencies,
                    links,
                },
                declared,
            ),
        );
    }

    /** Index the root and attach its graph, unless it has one. */
    async attachGraph(
        manifest: Digest,
        members: ReadonlyMap<string, DependencyBuild>,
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

        // index the root at its build versions, for its first primary runtime
        const built = reader.manifest;
        const outputs = Object.values(built.outputs);
        const runtime = present(
            PRIMARY_RUNTIMES.find((each) => outputs.some((output) => output.runtime === each)),
            `a primary runtime ${this.root.name} ships`,
        );
        const version = Version.parse(BuildManifest.package(built).version);
        const versions = { ...WorkspacePackage.#builtVersions(members), [this.root.name]: version };
        const modules = await this.index({ runtime, versions }, declared);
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

    /** Start every member's build after the members it requires, once per workspace. */
    #startEach(
        shared: WorkspaceMemberOptions,
        members: readonly WorkspaceMember[],
    ): ReadonlyMap<string, Promise<DependencyBuild>> {
        // start each as the pool leases compilers
        const started = new Map<string, Promise<DependencyBuild>>();
        for (const member of members) {
            const closure = this.#closureOf(member).map((each) => each.name);
            const build = this.workspace.build(member, shared, closure, () =>
                this.#storeMember(member, started, shared),
            );
            started.set(member.name, build);
        }

        return started;
    }

    /** Take a member's stored build, building it when missing. */
    async #storeMember(
        member: WorkspaceMember,
        started: ReadonlyMap<string, Promise<DependencyBuild>>,
        shared: WorkspaceMemberOptions,
    ): Promise<DependencyBuild> {
        // wait for the members it requires
        const required = new Map<string, DependencyBuild>();
        for (const name of this.#closureOf(member).map((each) => each.name)) {
            required.set(name, await found(started, name));
        }
        const dependencies = await this.#inputs(member, required);

        // take its stored build
        const outputs = outputsOf(member.packageJson);
        const { isUnreleased = false, ...given } = shared;
        const options = await this.#options(member, { ...given, outputs }, dependencies);
        const manifest = await this.#cachedPut(member, options, isUnreleased);
        const built = BuildManifest.package(await this.workspace.manifest(manifest));

        // root the build as the member's latest
        await this.#store.rootDirectory(member.directory, new Set([manifest]));

        return { kind: "destack", package: built, manifest };
    }

    /** Take a member's build, refusing sources edited meanwhile. */
    #cachedPut(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        isUnreleased: boolean,
    ): Promise<Digest> {
        // build in the member's span
        let cache: BuildCacheOutcome["cache"] | undefined;
        const answered = () =>
            cache === undefined ? {} : { "destack.workspace.build.cache": cache };

        return this.#scope.span(
            "destack.workspace.build",
            { "destack.package.name": member.name },
            async (span) => {
                // take the build and record the cache outcome
                const cached = await this.#takeBuild(member, options, isUnreleased);
                cache = cached.cache;
                span.setAttributes(answered());

                return cached.manifest;
            },
            { duration: { attributes: answered } },
        );
    }

    /** Key a member by its current sources, then take or build its build. */
    async #takeBuild(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        isUnreleased: boolean,
    ): Promise<BuildCacheOutcome> {
        // read the member's current sources
        const checkout = await this.workspace.checkoutOf(member.directory);
        const sources = await checkout.identify(member.directory, UNREAD_FILES);

        // build workspace members without versions, which releases stamp
        const names = new Set([member, ...this.#closureOf(member)].map((each) => each.name));
        const given = Object.entries(WorkspacePackage.#versionsOf(options)).filter(
            ([name]) => !names.has(name),
        );
        const source = import.meta.destack.package.version;
        const unversioned = Object.fromEntries(given);
        const versions = isUnreleased ? { ...unversioned, [member.name]: source } : unversioned;
        const stamped = { ...options, versions };

        // read the declarations evaluated before, else evaluate them
        const { cache } = this.#store;
        const evaluation = await this.#evaluationKey(member, options, sources, isUnreleased);
        const known = await cache.read(evaluation);
        const declarations =
            known === undefined
                ? await this.#evaluate(member, stamped, sources, evaluation)
                : schema
                      .array(DeclarationExport)
                      .parse(JSON.parse(new TextDecoder().decode(known)));

        // take the build of those declarations and interfaces, compiling it when missing
        const key = await this.#key(member, options, sources, isUnreleased, declarations);

        return await cache.build(key, () => this.#compile(member, stamped, sources, declarations));
    }

    /** Release a member's build at its version, with the toolchain's version in its closure. */
    async #release(
        member: WorkspaceMember,
        build: Digest,
        shared: WorkspaceMemberOptions,
    ): Promise<Digest> {
        // take the version asked, the workspace's, or the toolchain's for unreleased source
        const toolchain = import.meta.destack.package;
        const { version: workspace } = this.workspace;
        const versionOf = (name: string) =>
            shared.isUnreleased === true
                ? toolchain.version
                : (shared.versions?.[name] ?? workspace);
        const asked = versionOf(member.name);
        const versions = asked === undefined ? {} : { [member.name]: asked };
        const { files } = this.#store.environment;
        const { version } = (await readPackageJson(member.directory, files, versions)).package;

        // record the toolchain's version when the closure builds it, else the running one's
        const owners = [member, ...this.#closureOf(member)];
        const released = owners
            .flatMap((owner) => owner.releases)
            .find((release) => release.name === toolchain.name);
        const isMember = owners.some((owner) => owner.name === toolchain.name);
        const destack =
            (isMember ? versionOf(toolchain.name) : released?.version) ?? toolchain.version;

        return await this.#store.release(build, { version, destack });
    }

    /** Evaluate a member's declarations and keep them, refusing sources that changed. */
    async #evaluate(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        sources: Digest,
        evaluation: Digest,
    ): Promise<readonly DeclarationExport[]> {
        // evaluate them with the member's compiler
        const { declarations } = await this.#use(member, (compiler) => compiler.evaluate(options));
        await this.#requireSources(member, sources);

        // keep them for the next build of the same sources and dependency builds
        const json = JSON.stringify(declarations);
        await this.#store.cache.write(evaluation, new TextEncoder().encode(json));

        return declarations;
    }

    /** Compile a member, refusing sources that changed. */
    async #compile(
        member: WorkspaceMember,
        options: PackageBuildOptions,
        sources: Digest,
        declarations: readonly DeclarationExport[],
    ): Promise<Digest> {
        // compile it with the member's compiler
        const compiled = await this.#use(member, (compiler) =>
            compiler.build(options, declarations),
        );
        const { crypto } = this.#store.environment;
        const manifest = await BuildStore.digest(compiled.build.manifest, crypto);
        await this.#requireSources(member, sources);

        return manifest;
    }

    /** Refuse a member whose sources changed since they were identified. */
    async #requireSources(member: WorkspaceMember, sources: Digest): Promise<void> {
        const listed = await Checkout.list(member.directory, this.#store.environment, "directory");
        if ((await listed.identify(member.directory, UNREAD_FILES)) !== sources) {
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
        const inputs = await this.#releaseRoots(member);
        for (const each of this.#closureOf(member)) {
            inputs[each.name] = found(stored, each.name);
        }

        return inputs;
    }

    /** Take the roots of the host's builtins and the closure's releases. */
    async #releaseRoots(member: WorkspaceMember): Promise<Record<string, DependencyRelease>> {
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

    /** List the npm releases of a member's npm dependencies. */
    async #npmReleases(member: WorkspaceMember): Promise<string[]> {
        // list each npm dependency's closure by name, version and integrity
        const releases = new Set<string>();
        for (const directory of member.npm.values()) {
            for (const each of (await this.workspace.npm.open(directory)).closure()) {
                const { package: released, integrity } = each.release;
                releases.add(`${released.name}@${released.version} ${integrity}`);
            }
        }

        return [...releases].toSorted();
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
            members: this.#closureOf(member).map((each) => each.name),
            directory: member.directory,
            dependencies,
            links: await this.#releaseLinks(),
        };
    }

    /** Read the links of every release's image by build. */
    async #releaseLinks(): Promise<Readonly<Record<Digest, Readonly<Record<string, Digest>>>>> {
        const releases = [...(await this.#resolvedReleases()).values()];

        return Object.fromEntries(releases.flatMap(({ image }) => Object.entries(image.builds)));
    }

    /** Key a member's build by its sources, toolchain and dependency interfaces. */
    async #key(
        member: WorkspaceMember,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
        isUnreleased: boolean,
        declarations: readonly DeclarationExport[],
    ): Promise<Digest> {
        // read each dependency's interface
        const interfaces = await Promise.all(
            Object.entries(options.dependencies).map(
                async ([name, dependency]) =>
                    [name, (await this.workspace.manifest(dependency.manifest)).interface] as const,
            ),
        );

        return await Digest.json(
            {
                kind: "member",
                ...(await this.#sources(member, options, checkout)),
                isUnreleased,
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
        isUnreleased: boolean,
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
                isUnreleased,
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
            configuration:
                options.configuration === undefined
                    ? null
                    : await this.#digestFile(resolve(member.directory, options.configuration)),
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

    /** Digest a file's bytes, null for a missing file. */
    async #digestFile(path: string): Promise<string | null> {
        const { files, crypto } = this.workspace.compilers.store.environment;
        try {
            return await Digest.of(await files.readFile(path), crypto);
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return null;
            }
            throw error;
        }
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
