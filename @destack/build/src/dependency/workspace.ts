import type { IndexedDeclarations } from "../build/message.ts";
import { EvaluatedDeclaration } from "../declaration/evaluation.ts";
import { dirname, join, resolve } from "node:path";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import type { BunLockfile } from "@destack/check/bun";
import { DomainError } from "@destack/error";
import {
    type DeclarationDescription,
    type DependencyRelease,
    type PackageVersion,
    PackageDefinition,
    PackageJson,
    PackageName,
    type graph,
    DependencyName,
} from "@destack/package";
import { type BuildReader, BuildImage, PackageManifest } from "@destack/package/manifest";
import { PackageLocator } from "@destack/package/locator";
import { PRIMARY_RUNTIMES } from "@destack/package/runtime";
import { Digest, found, nth, present, schema, Text, Version } from "@destack/schema";
import { NpmInstallation, type NpmUnit } from "./npm.ts";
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
import { ImageBundle } from "../compile/image.ts";
import type { PackageRole } from "@destack/package";
import type { DependencyBuild } from "./tree.ts";
import type {} from "@destack/package/import-meta";
import { TelemetryScope } from "@destack/telemetry";
import { Checkout } from "@destack/check/workspace";

/** The name and dependencies of a package file a frozen install reads without a lockfile. */
const UnlockedPackage = schema.looseObject({
    name: schema.string(),
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The lockfile Bun writes at a workspace's root. */
const LOCKFILE = "bun.lock";

/** The bunfig Bun reads from its configuration directory, beneath a project's own. */
const GLOBAL_BUNFIG = ".bunfig.toml";

/** Where a building machine resolves Destack packages: its universe's npm address and scopes. */
export interface WorkspaceRegistry {
    /** The universe's npm address, such as `https://destack.app/.npm/`. */
    readonly url: string;
    /** The scopes it serves beyond the package's own and declared ones: the builtins'. */
    readonly scopes: readonly string[];
}

/** The files no build reads: test modules, the tests folder and recipes. */
const UNREAD_FILES = [/(?:^|\/)[^/]*\.test\.[^/]+$/u, /^tests\//u, /(?:^|\/)justfile$/u];

/** A Destack package of a workspace, built as one unit on its dependencies' builds. */
interface WorkspaceUnit {
    /** The package's name. */
    readonly name: string;
    /** The package's directory. */
    readonly directory: string;
    /** The package's package.json and destack.json, as read at open. */
    readonly packageJson: PackageJson;
    /** The names of the workspace units it requires. */
    readonly requires: readonly string[];
    /** The Destack packages it requires from outside the workspace, built as releases. */
    readonly releases: readonly PackageVersion[];
    /** The npm packages it requires at runtime, by import name, at their real directories. */
    readonly npm: ReadonlyMap<string, string>;
}

/** A build of a workspace's root, sharing its deadline, versions and stamping with its units. */
export type WorkspaceBuildOptions = Omit<
    PackageBuildOptions,
    "directory" | "dependencies" | "links"
> & {
    /** Whether every unit builds unreleased source, at its release's dev build version. */
    readonly isUnreleased?: boolean;
};

/** What a workspace's units share when stored: cancellation, deadline, versions, stamping. */
export type WorkspaceUnitOptions = Pick<
    WorkspaceBuildOptions,
    "signal" | "timeout" | "versions" | "isUnreleased"
>;

/** The compilers a workspace builds with, and the store they build into. */
export type WorkspaceCompilers = Pick<
    CompilerPool,
    "store" | "fingerprint" | "use" | "installation"
>;

/** Find a release outside the workspace by its image's digest, storing its image and builds. */
export type ReleaseResolver = (dependency: PackageVersion) => Promise<Digest>;

/** A release the workspace requires: its image, its root build and where it comes from. */
export interface WorkspaceRelease {
    /** The release's image. */
    readonly image: BuildImage;
    /** The release's root build, which its dependents compile against. */
    readonly root: DependencyRelease;
    /** Where the release comes from: the host as a builtin, or the resolver. */
    readonly source: "host" | "resolver";
}

/** Which workspace members a build compiles from source: all, or the publishing account's. */
export type WorkspaceSelection = "all" | "account";

/** How a workspace opens: its release resolver, the members it compiles and the host's builtins. */
export interface WorkspaceOptions {
    /** Find the releases the units require from outside the workspace, absent for none. */
    readonly resolver?: ReleaseResolver;
    /** Which members a build compiles from source, all by default. */
    readonly selection?: WorkspaceSelection;
    /** The images of the builtins the host provides, none by default. */
    readonly host?: readonly BuildImage[];
    /** The version every unit releases at, as a release of the whole workspace gives one. */
    readonly version?: Version;
    /** The directories of packages from outside the checkout, by name, as `go.work`'s `use`. */
    readonly links?: Readonly<Record<string, string>>;
}

/** The npm name a workspace member's `package.json` gives it. */
const MemberName = schema.looseObject({ name: schema.string().min(1) });

/** A checkout's Destack workspace as read once: its members, files, npm releases and toolchain. */
export class Workspace {
    /** The directory the workspace was opened at, whose package `package` takes by default. */
    readonly directory: string;
    /** The compilers the units compile with, and the store they build into. */
    readonly compilers: WorkspaceCompilers;
    /** The fingerprint of the toolchain building the units. */
    readonly toolchain: Digest;
    /** The files of the git checkout enclosing the workspace, which the units' keys read. */
    readonly checkout: Checkout;
    /** The npm packages the lockfile locks, each stored once as a unit. */
    readonly npm: NpmInstallation;
    /** Find the releases the units require from outside the workspace, absent for none. */
    readonly resolver: ReleaseResolver | undefined;
    /** The images of the builtins the host provides. */
    readonly host: readonly BuildImage[];
    /** The version every unit releases at, absent where each build gives its own. */
    readonly version: Version | undefined;
    /** The directories of packages taken from outside the checkout, by name. */
    readonly links: Readonly<Record<string, string>>;
    /** The real directories of the workspace's members. */
    readonly #members: ReadonlySet<string>;
    /** Which members compile as units: all of them, or those of each package's account. */
    readonly #selection: WorkspaceSelection;
    /** The units visited so far, by compiled account and directory. */
    readonly #units = new Map<string, Map<string, WorkspaceUnit>>();
    /** Each unit's stored build, by the options that shape it. */
    readonly #builds = new Map<WorkspaceUnit, Map<string, Promise<DependencyBuild>>>();
    /** Each unit's image, by the options that shape its build. */
    readonly #images = new Map<WorkspaceUnit, Map<string, Promise<Digest>>>();
    /** Each unit's attached graph, by the options that shape its build. */
    readonly #graphs = new Map<WorkspaceUnit, Map<string, Promise<void>>>();
    /** Each manifest read, by its digest, which names its content. */
    readonly #manifests = new Map<Digest, Promise<PackageManifest>>();

    /** Store what every package of the workspace shares. */
    private constructor(
        directory: string,
        compilers: WorkspaceCompilers,
        shared: {
            readonly toolchain: Digest;
            readonly checkout: Checkout;
            readonly npm: NpmInstallation;
            readonly members: ReadonlySet<string>;
        },
        options: WorkspaceOptions,
    ) {
        // store the directory, the compilers and what the units' keys read
        this.directory = directory;
        this.compilers = compilers;
        this.toolchain = shared.toolchain;
        this.checkout = shared.checkout;
        this.npm = shared.npm;
        this.#members = shared.members;

        // store how packages resolve outside releases and select their units
        this.resolver = options.resolver;
        this.host = options.host ?? [];
        this.version = options.version;
        this.links = options.links ?? {};
        this.#selection = options.selection ?? "all";
    }

    /** Read a checkout's workspace once: its members, files, npm installation and toolchain. */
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

    /** Install a directory's locked dependencies or update its lockfile, answering the lockfile. */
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

        // refuse a frozen install of a package with dependencies and no lockfile, leaving one without any
        if (lockfile === undefined && options.isFrozen) {
            const authored = UnlockedPackage.parse(
                JSON.parse(await files.readTextFile(join(directory, "package.json"))),
            );
            if (Object.keys(authored.dependencies ?? {}).length > 0) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `dependencies of '${authored.name}' are invalid: it has no lockfile, so run bun install and commit bun.lock`,
                );
            }

            return undefined;
        }
        const root = lockfile === undefined ? directory : await Workspace.#locate(lockfile, files);

        // run the host's executable as Bun without package scripts, offline when frozen
        const command = [
            process.executable,
            "install",
            "--ignore-scripts",
            ...(options.isFrozen ? ["--frozen-lockfile", "--prefer-offline"] : []),
        ];
        const configuration =
            options.registry === undefined
                ? undefined
                : await Workspace.#configure(root, options.registry, files);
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

        // fail with Bun's message, naming the workspace's package
        options.signal.throwIfAborted();
        if (code !== 0) {
            const { name } = (await readPackageJson(root, files)).package;
            const message = new TextDecoder().decode(stderr).trim();
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependencies of '${name}' are invalid: bun install exited with status ${code}: ${message}`,
            );
        }

        // answer the lockfile Bun left, none for a workspace without dependencies
        const written = join(root, LOCKFILE);

        return (await files.exists(written)) ? written : undefined;
    }

    /** Write a configuration directory whose bunfig sends Destack scopes to a registry. */
    static async #configure(
        root: string,
        registry: WorkspaceRegistry,
        files: FileSystem,
    ): Promise<string> {
        // take the builtins', own and declared scopes
        const { name } = (await readPackageJson(root, files)).package;
        const definition = join(root, "destack.json");
        const declared = (await files.exists(definition))
            ? (PackageDefinition.read(await files.readTextFile(definition), definition).scopes ??
              [])
            : [];
        const own = PackageName.safeParse(name).success
            ? [`@${PackageName.split(name).handle}`]
            : [];
        const scopes = [...new Set([...registry.scopes, ...own, ...declared])].toSorted();

        // write them into a bunfig Bun merges beneath the workspace's
        const directory = await files.makeTemporaryDirectory("destack-registry-");
        const lines = scopes.map((scope) => `"${scope}" = { url = "${registry.url}" }`);
        await files.writeTextFile(
            join(directory, GLOBAL_BUNFIG),
            ["[install.scopes]", ...lines, ""].join("\n"),
        );

        return directory;
    }

    /** Read the lockfile's members, the checkout, the toolchain and the locked npm releases. */
    static async #open(
        directory: string,
        compilers: WorkspaceCompilers,
        options: WorkspaceOptions,
    ): Promise<Workspace> {
        // read the workspace's members by their real directories, the package alone without a lockfile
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

        // read the toolchain, the checkout and the locked npm releases the units' keys read
        const toolchain = await compilers.fingerprint.digest();
        const checkout = await Checkout.list(workspace, environment);
        const locked = lockfile === undefined ? {} : readLockedReleases(lockfile);
        const conversion = await compilers.fingerprint.conversion();
        const npm = compilers.installation(locked, conversion);

        return new Workspace(directory, compilers, { toolchain, checkout, npm, members }, options);
    }

    /** Read the closure of Destack members a package requires, in build order, the package last. */
    async package(directory: string = this.directory): Promise<WorkspacePackage> {
        // select the units the package's account compiles, all of them unless selected by account
        const { files } = this.compilers.store.environment;
        const root = await files.realPath(directory);
        const account = PackageName.split((await readPackageJson(root, files)).package.name).handle;
        const scope = this.#selection === "all" ? "" : account;
        const compiled = (name: string) =>
            this.#selection === "all" || PackageName.split(name).handle === account;

        // walk the Destack members it requires through their installed links, each member once per workspace
        let units = this.#units.get(scope);
        if (units === undefined) {
            units = new Map();
            this.#units.set(scope, units);
        }
        const locator = new PackageLocator(files, import.meta.destack.package.version);
        const walk = {
            locator,
            links: this.links,
            files,
            members: this.#members,
            compiled,
            units,
            visiting: new Set<string>(),
        };
        const visited = await Workspace.#visit(root, walk);

        return new WorkspacePackage(Workspace.#ordered(visited, units), this);
    }

    /** Read the directories of the workspace's members by package name, as another links them. */
    async members(): Promise<Readonly<Record<string, string>>> {
        const { files } = this.compilers.store.environment;
        const named = await Promise.all(
            [...this.#members].map(async (directory) => {
                // read each member's npm name, a Destack package or not
                const text = await files.readTextFile(join(directory, "package.json"));
                const { name } = MemberName.parse(JSON.parse(text));

                return [name, directory] as const;
            }),
        );

        return Object.fromEntries(named);
    }

    /** Read a stored build's manifest once per workspace, as its digest names its content. */
    manifest(digest: Digest): Promise<PackageManifest> {
        let read = this.#manifests.get(digest);
        if (read === undefined) {
            read = this.compilers.store.get(digest);
            this.#manifests.set(digest, read);
        }

        return read;
    }

    /** Take a unit's stored build once per workspace and options, starting it when first asked. */
    unitBuild(
        unit: WorkspaceUnit,
        shared: WorkspaceUnitOptions,
        closure: readonly string[],
        start: () => Promise<DependencyBuild>,
    ): Promise<DependencyBuild> {
        return Workspace.#once(this.#builds, unit, shared, closure, start);
    }

    /** Attach a unit's graph once per workspace and options, starting it when first asked. */
    unitGraph(
        unit: WorkspaceUnit,
        shared: WorkspaceUnitOptions,
        closure: readonly string[],
        start: () => Promise<void>,
    ): Promise<void> {
        return Workspace.#once(this.#graphs, unit, shared, closure, start);
    }

    /** Take a unit's image once per workspace and options, starting it when first asked. */
    unitImage(
        unit: WorkspaceUnit,
        shared: WorkspaceUnitOptions,
        closure: readonly string[],
        start: () => Promise<Digest>,
    ): Promise<Digest> {
        return Workspace.#once(this.#images, unit, shared, closure, start);
    }

    /** Take a unit's value started once per options that shape its build: versions and stamping. */
    static #once<Value>(
        started: Map<WorkspaceUnit, Map<string, Promise<Value>>>,
        unit: WorkspaceUnit,
        shared: WorkspaceUnitOptions,
        closure: readonly string[],
        start: () => Promise<Value>,
    ): Promise<Value> {
        // key the options that shape the build: the versions of the unit and its closure, and stamping
        const names = new Set([unit.name, ...closure]);
        const versions = Object.entries(shared.versions ?? {})
            .filter(([name]) => names.has(name))
            .toSorted(([left], [right]) => Text.compare(left, right));
        const shaping = JSON.stringify({
            versions,
            isUnreleased: shared.isUnreleased ?? false,
        });

        // start it unless another package started it already
        let byOptions = started.get(unit);
        if (byOptions === undefined) {
            byOptions = new Map();
            started.set(unit, byOptions);
        }
        let value = byOptions.get(shaping);
        if (value === undefined) {
            value = start();
            byOptions.set(shaping, value);
        }

        return value;
    }

    /** Order a unit's closure so each unit comes after the units it requires, the unit last. */
    static #ordered(
        unit: WorkspaceUnit,
        units: ReadonlyMap<string, WorkspaceUnit>,
    ): WorkspaceUnit[] {
        // walk the requirements depth first by name, placing each unit once its requirements are placed
        const named = new Map([...units.values()].map((each) => [each.name, each] as const));
        const ordered: WorkspaceUnit[] = [];
        const placed = new Set<string>();
        const pending: { readonly unit: WorkspaceUnit; readonly isExpanded: boolean }[] = [
            { unit, isExpanded: false },
        ];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            // place an expanded unit once
            if (next.isExpanded) {
                if (!placed.has(next.unit.name)) {
                    placed.add(next.unit.name);
                    ordered.push(next.unit);
                }
            }
            // expand an unplaced unit: itself after its requirements
            else if (!placed.has(next.unit.name)) {
                pending.push({ unit: next.unit, isExpanded: true });
                for (const name of next.unit.requires.toReversed()) {
                    pending.push({ unit: found(named, name), isExpanded: false });
                }
            }
        }

        return ordered;
    }

    /** Visit a member and the Destack members it requires, each before the members requiring it. */
    static async #visit(
        from: string,
        walk: {
            readonly locator: PackageLocator;
            readonly links: Readonly<Record<string, string>>;
            readonly files: FileSystem;
            readonly members: ReadonlySet<string>;
            readonly compiled: (name: string) => boolean;
            readonly units: Map<string, WorkspaceUnit>;
            readonly visiting: Set<string>;
        },
    ): Promise<WorkspaceUnit> {
        // take a visited unit, refusing a cycle through one being visited
        const known = walk.units.get(from);
        if (known !== undefined) {
            return known;
        }
        if (walk.visiting.has(from)) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `workspace dependency '${from}' is invalid: it is part of a dependency cycle`,
            );
        }
        walk.visiting.add(from);
        const packageJson = await readPackageJson(from, walk.files);
        const name = packageJson.package.name;

        // split each runtime or listed dependency once into units and npm packages, leaving the rest to the compiler
        const listed = packageJson.definition.extensions ?? [];
        const requires: string[] = [];
        const releases: PackageVersion[] = [];
        const npm = new Map<string, string>();
        for (const dependency of new Set([
            ...PackageJson.runtimeDependencies(packageJson),
            ...listed,
        ])) {
            // find the dependency where the workspace links it, else where it is installed
            const installed =
                walk.links[dependency] ?? (await walk.locator.directory(dependency, from));
            const resolved =
                installed === undefined ? undefined : await walk.files.realPath(installed);
            const isOptional =
                !listed.includes(dependency) && PackageJson.isOptional(packageJson, dependency);
            const isDestack =
                resolved !== undefined && (await walk.files.exists(join(resolved, "destack.json")));
            const isMember =
                resolved !== undefined &&
                walk.members.has(resolved) &&
                (!isDestack || walk.compiled(dependency));
            // refuse a missing dependency the package cannot build without
            if (resolved === undefined && !isOptional) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `dependency '${dependency}' of '${name}' is invalid: it is missing`,
                );
            }
            // build a Destack member as a unit
            else if (resolved !== undefined && isMember && isDestack) {
                requires.push((await Workspace.#visit(resolved, walk)).name);
            }
            // take a Destack package from outside the workspace as a release
            else if (resolved !== undefined && !isMember && isDestack) {
                releases.push((await readPackageJson(resolved, walk.files)).package);
            }
            // take an npm package from outside the workspace, stored as npm units
            else if (resolved !== undefined && !isMember && !isDestack) {
                npm.set(dependency, resolved);
            }
        }
        const visited = { name, directory: from, packageJson, requires, releases, npm };
        walk.units.set(from, visited);

        return visited;
    }

    /** Find the workspace a lockfile belongs to, past a link to it. */
    static async #locate(lockfile: BunLockfile, files: FileSystem): Promise<string> {
        return dirname(await files.realPath(join(lockfile.directory, "bun.lock")));
    }
}

/** The declarations a unit's evaluation keeps in the cache. */
const EVALUATED = schema.array(EvaluatedDeclaration);

/** A package of a workspace with the units it requires, each built on its dependencies' builds. */
export class WorkspacePackage {
    /** The units of the package's closure, each after the units it requires, the package last. */
    readonly units: readonly WorkspaceUnit[];
    /** The package the units build up to, on the builds of the units before it. */
    readonly root: WorkspaceUnit;
    /** The workspace the package belongs to, whose state its units share. */
    readonly workspace: Workspace;
    /** The units, by package name. */
    readonly #named: ReadonlyMap<string, WorkspaceUnit>;
    /** The releases resolved once a build first needs them, each with its image and root. */
    #releases: Promise<ReadonlyMap<string, WorkspaceRelease>> | undefined;
    /** The spans and durations of the units' builds and images. */
    readonly #scope: TelemetryScope;

    /** Store a closure's units in build order, the package last, in its workspace. */
    constructor(units: readonly WorkspaceUnit[], workspace: Workspace) {
        // store the units, the package and its workspace
        this.units = units;
        this.root = nth(units, units.length - 1);
        this.workspace = workspace;
        this.#named = new Map(units.map((unit) => [unit.name, unit]));
        this.#scope = TelemetryScope.of(
            import.meta.destack.package,
            workspace.compilers.store.environment.telemetry,
        );
    }

    /** Resolve each release the units require once a build first needs them. */
    #resolvedReleases(): Promise<ReadonlyMap<string, WorkspaceRelease>> {
        this.#releases ??= this.#resolveReleases();

        return this.#releases;
    }

    /** Resolve each release the units require, and each builtin the host provides, to its image. */
    async #resolveReleases(): Promise<ReadonlyMap<string, WorkspaceRelease>> {
        // take each package the host provides as a builtin from its image
        const releases = new Map<string, WorkspaceRelease>();
        const versions = new Map<string, string>();
        for (const image of this.workspace.host) {
            const { name, version } = (await this.workspace.manifest(image.root)).package;
            const root = present((await this.#store.entriesOf(image))[name], `the root of ${name}`);
            releases.set(name, { image, root, source: "host" });
            versions.set(name, version);
        }

        // refuse a builtin whose host version misses a unit's range or tag
        for (const unit of this.units) {
            const ranges = PackageJson.ranges(unit.packageJson);
            for (const release of unit.releases) {
                const version = versions.get(release.name);
                const range = ranges[release.name] ?? "*";
                if (version !== undefined && !Version.meets(version, range)) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `dependency '${release.name}' of '${unit.name}' is invalid: it requires '${range}' and the host provides '${version}'`,
                    );
                }
            }
        }

        // refuse the other required releases to a workspace without a resolver
        const resolver = this.workspace.resolver;
        const required = new Map(
            this.units
                .flatMap((unit) => unit.releases)
                .filter((each) => !releases.has(each.name))
                .map((each) => [each.name, each] as const),
        );
        if (required.size > 0 && resolver === undefined) {
            const names = [...required.keys()].toSorted().join(", ");
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `workspace is invalid: it requires Destack packages '${names}' outside it and has no release resolver for them`,
            );
        }

        // resolve each other release to its image and its root build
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

    /** The store the workspace's units build into. */
    get #store(): LocalBuildStore {
        return this.workspace.compilers.store;
    }

    /** Build the root on its dependencies' builds with the given outputs, read from the store. */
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

    /** Make an image of the root's build with every build it runs with, npm units among them. */
    async image(root: Digest, shared: WorkspaceUnitOptions = {}): Promise<Digest> {
        // build the units it runs with, and attach the graph of each build it ships at once as the pool allows
        const units = await this.#storeEach(shared, this.#dependencies);
        await Promise.all([
            this.attachGraph(root, units),
            ...this.#dependencies.map((unit) =>
                this.#attachUnitGraph(unit, found(units, unit.name), units),
            ),
        ]);

        return await this.#image(this.root, root, units);
    }

    /** Bundle a release image's browser output, its builtins inlined to what its entries reach. */
    async release(image: Digest): Promise<Digest> {
        // inline the host's builtins the workspace compiled against, by package name
        const hosted = new Map(
            await Promise.all(
                this.workspace.host.map(
                    async (each) =>
                        [(await this.workspace.manifest(each.root)).package.name, each] as const,
                ),
            ),
        );

        return await ImageBundle.release(image, this.#store, {
            builtins: new Set(),
            shared: new Set(),
            platform: new Map(),
            exports: "every",
            hosted,
        });
    }

    /** Build and make an image of every unit, by name, each as soon as what it reads is built. */
    async imageUnits(
        shared: WorkspaceUnitOptions,
    ): Promise<ReadonlyMap<string, { readonly build: DependencyBuild; readonly image: Digest }>> {
        // start every unit's build, and store the npm units the workspace installs, which need only the lockfile
        const started = this.#startEach(shared, this.units);
        const installed = this.#storeInstalled();

        // attach each unit's graph and make its image once it and its closure are built, each once per workspace
        const imaged = this.units.map(async (unit) => {
            // wait for the unit's build and its closure's
            const built = new Map<string, DependencyBuild>();
            for (const each of [unit, ...this.#closureOf(unit)]) {
                built.set(each.name, await found(started, each.name));
            }

            // attach its graph, then make its image
            const build = found(built, unit.name);
            const closure = this.#closureOf(unit).map((each) => each.name);
            await this.workspace.unitGraph(unit, shared, closure, () =>
                this.#attachUnitGraph(unit, build, built),
            );
            const image = await this.workspace.unitImage(unit, shared, closure, () =>
                this.#image(unit, build.manifest, built),
            );
            const { role } = await this.workspace.manifest(build.manifest);
            const isRelease = Version.isRelease(build.package.version);

            return [unit.name, { build, image, role, isRelease, built }] as const;
        });

        // let every build, npm unit and image settle before refusing a failure
        const images = settleAll(imaged);
        await settleAll<unknown>([images, installed]);
        const made = await images;

        // share the npm units two or more release bundles keep, apps' among them, leaving the host's to their builds
        const platform = await this.#platformUnits(this.workspace.host);
        const releasing = made.filter(([, { role, isRelease }]) =>
            WorkspacePackage.#isBundled(role, isRelease),
        );
        const kept = await Promise.all(
            releasing.map(async ([, { image, built }]) =>
                this.#keptUnits(image, await this.#builtins(built), platform),
            ),
        );
        const sharedUnits = WorkspacePackage.#shared(kept);

        // bundle each release builtin and app against the shared units, inlining the rest
        const bundled = await Promise.all(
            made.map(async ([name, { build, image, role, isRelease, built }]) => {
                // bundle a release app or builtin, keeping a library's or a development image
                const isImageBundled = WorkspacePackage.#isBundled(role, isRelease);
                const builtins = await this.#builtins(built);
                const linked = {
                    builtins,
                    shared: sharedUnits,
                    platform,
                    hosted: new Map(),
                    exports: "every" as const,
                };
                const released = isImageBundled
                    ? await ImageBundle.release(image, this.#store, linked)
                    : image;

                return [
                    name,
                    { build, image: released, role, builtins, isBundled: isImageBundled },
                ] as const;
            }),
        );

        // refuse an app inlining an npm package a builtin it links inlines too, host builtins included
        const inlined = new Map<string, Readonly<Record<string, string>>>();
        for (const [name, { image, role, isBundled }] of bundled) {
            if (isBundled && role === "builtin") {
                inlined.set(name, await this.#inlined((await this.#store.image(image)).root));
            }
        }
        for (const image of this.workspace.host) {
            const { package: hosted } = await this.workspace.manifest(image.root);
            inlined.set(hosted.name, await this.#inlined(image.root));
        }
        for (const [name, { image, role, builtins, isBundled }] of bundled) {
            if (isBundled && role === "app") {
                const own = await this.#inlined((await this.#store.image(image)).root);
                WorkspacePackage.#refuseTwice(name, own, builtins, inlined);
            }
        }

        // bundle each shared unit to the subpaths the bundled images import of it
        const releases = bundled.flatMap(([, each]) => (each.isBundled ? [each.image] : []));
        const replaced =
            releases.length > 0
                ? await this.#scope.span(
                      "destack.workspace.release.shared",
                      {
                          "destack.package.name": this.root.name,
                          "destack.bundle.units": sharedUnits.size,
                      },
                      async (span) => {
                          const bundledUnits = await this.#bundleShared(sharedUnits, releases);
                          span.setAttribute("destack.bundle.reached", bundledUnits.size);

                          return bundledUnits;
                      },
                      { level: "info" },
                  )
                : new Map<Digest, Digest>();

        // link each image to the bundled shared units
        const released = await Promise.all(
            bundled.map(async ([name, { build, image }]) => {
                const relinked =
                    replaced.size === 0
                        ? image
                        : await this.#store.putImage(
                              BuildImage.relinked(await this.#store.image(image), replaced),
                          );

                return [name, { build, image: relinked }] as const;
            }),
        );

        return new Map(released);
    }

    /** Read the npm units some images' roots import by name, with their browser exports. */
    async #platformUnits(
        images: readonly BuildImage[],
    ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
        const units = new Map<string, ReadonlySet<string>>();
        for (const image of images) {
            for (const { specifier, target } of await this.#imports(image)) {
                // take an npm unit's browser exports
                const name = DependencyName.of(specifier);
                const manifest = await this.#store.get(target);
                if (!PackageManifest.isPackage(manifest)) {
                    const exports = PackageManifest.outputs(manifest, "browser").flatMap((output) =>
                        Object.keys(output.exports),
                    );
                    units.set(name, new Set(exports));
                }
            }
        }

        return units;
    }

    /** Bundle each shared unit to the subpaths release bundles import, answering its build. */
    async #bundleShared(
        units: ReadonlySet<Digest>,
        images: readonly Digest[],
    ): Promise<ReadonlyMap<Digest, Digest>> {
        // note the subpaths an image's root imports of each shared unit, answering the units reached anew
        const reached = new Map<Digest, Set<string>>();
        const sources = new Map<Digest, BuildImage>();
        const reach = async (value: BuildImage) => {
            // note each new subpath of a shared unit the root imports
            const grown = new Set<Digest>();
            for (const { specifier, target } of await this.#imports(value)) {
                const subpaths = reached.get(target);
                const subpath = DependencyName.subpath(specifier);
                const isNew = subpaths?.has(subpath) !== true;
                if (units.has(target) && isNew) {
                    reached.set(target, new Set([...(subpaths ?? []), subpath]));
                    sources.set(target, sources.get(target) ?? value);
                    grown.add(target);
                }
            }

            return grown;
        };

        // start at the release images
        let grown = new Set<Digest>();
        for (const digest of images) {
            for (const unit of await reach(await this.#store.image(digest))) {
                grown.add(unit);
            }
        }

        // bundle each unit reached anew to its subpaths, following what its bundle imports, until no unit grows
        const replaced = new Map<Digest, Digest>();
        while (grown.size > 0) {
            const next = new Set<Digest>();
            for (const unit of grown) {
                const image = await this.#store.putImage(BuildImage.at(found(sources, unit), unit));
                const linked = {
                    builtins: new Set<string>(),
                    shared: units,
                    platform: new Map(),
                    hosted: new Map(),
                    exports: found(reached, unit),
                };
                const released = await this.#store.image(
                    await ImageBundle.release(image, this.#store, linked),
                );
                replaced.set(unit, released.root);
                for (const each of await reach(released)) {
                    next.add(each);
                }
            }
            grown = next;
        }

        return replaced;
    }

    /** List the specifiers an image's root imports in browsers, each with its linked build. */
    async #imports(
        image: BuildImage,
    ): Promise<readonly { readonly specifier: string; readonly target: Digest }[]> {
        const reader = await this.#store.contents(image.root);

        return [...(await reader.specifiers("browser"))].flatMap((specifier) => {
            const target = BuildImage.resolve(image, image.root, DependencyName.of(specifier));

            return target === undefined ? [] : [{ specifier, target }];
        });
    }

    /** Tell whether a unit's image is bundled: a release app's or builtin's. */
    static #isBundled(role: PackageRole, isRelease: boolean): boolean {
        return isRelease && (role === "app" || role === "builtin");
    }

    /** List the npm units an image's bundle keeps, bundled with the units it reaches external. */
    async #keptUnits(
        digest: Digest,
        builtins: ReadonlySet<string>,
        platform: ReadonlyMap<string, ReadonlySet<string>>,
    ): Promise<ReadonlySet<Digest>> {
        // bundle the image with its reachable units external, so its bundle imports only those it uses
        const reached = await this.#bundledUnits(await this.#store.image(digest));
        const linked = {
            builtins,
            shared: reached,
            platform,
            hosted: new Map(),
            exports: "every" as const,
        };
        const released = await this.#store.image(
            await ImageBundle.release(digest, this.#store, linked),
        );
        const imported = await this.#imports(released);

        return new Set(imported.flatMap(({ target }) => (reached.has(target) ? [target] : [])));
    }

    /** List the npm units two or more bundles keep, which their platform shares. */
    static #shared(kept: readonly ReadonlySet<Digest>[]): ReadonlySet<Digest> {
        // count the bundles keeping each unit
        const counts = new Map<Digest, number>();
        for (const unit of kept.flatMap((units) => [...units])) {
            counts.set(unit, (counts.get(unit) ?? 0) + 1);
        }

        return new Set([...counts].filter(([, count]) => count > 1).map(([unit]) => unit));
    }

    /** Read the npm packages a build's bundled browser output took in, by name. */
    async #inlined(build: Digest): Promise<Readonly<Record<string, string>>> {
        const outputs = PackageManifest.outputs(await this.#store.get(build), "browser");

        return Object.fromEntries(outputs.flatMap((output) => Object.entries(output.inlined)));
    }

    /** Refuse an app bundling an npm package a builtin it links bundles too. */
    static #refuseTwice(
        name: string,
        own: Readonly<Record<string, string>>,
        builtins: ReadonlySet<string>,
        inlined: ReadonlyMap<string, Readonly<Record<string, string>>>,
    ): void {
        // compare by name, as two versions of a package on one page are two copies as well
        for (const builtin of [...builtins].toSorted()) {
            const theirs = inlined.get(builtin) ?? {};
            const twice = Object.keys(own).filter((unit) => Object.hasOwn(theirs, unit));
            if (twice.length > 0) {
                const units = twice.toSorted().join("', '");
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `app '${name}' is invalid: it and builtin '${builtin}' each bundle '${units}', which the platform shares instead`,
                );
            }
        }
    }

    /** List the npm units an image's bundle would take in, builtins left to their own. */
    async #bundledUnits(image: BuildImage): Promise<ReadonlySet<Digest>> {
        // follow what each build reached imports, from the root, stopping at the builtins the page links
        const units = new Set<Digest>();
        const reached = new Set<Digest>([image.root]);
        const pending = [image.root];
        for (let build = pending.pop(); build !== undefined; build = pending.pop()) {
            for (const specifier of await this.#browserImports(build)) {
                const target = BuildImage.resolve(image, build, DependencyName.of(specifier));
                const manifest = target === undefined ? undefined : await this.#store.get(target);
                const isTaken =
                    target !== undefined && manifest !== undefined && manifest.role !== "builtin";

                // take a build in once, noting an npm unit
                if (isTaken && !reached.has(target)) {
                    reached.add(target);
                    pending.push(target);
                    if (!PackageManifest.isPackage(manifest)) {
                        units.add(target);
                    }
                }
            }
        }

        return units;
    }

    /** List the specifiers a build's browser modules import. */
    async #browserImports(build: Digest): Promise<readonly string[]> {
        // read a package's modules, whose views no export lists, else an npm unit's exports
        const manifest = await this.#store.get(build);

        return PackageManifest.isPackage(manifest)
            ? [...(await (await this.#store.contents(build)).specifiers("browser"))]
            : PackageManifest.outputs(manifest, "browser").flatMap((output) =>
                  Object.values(output.exports).flatMap((exported) => exported.imports),
              );
    }

    /** Name the builtins a unit runs with: those of its closure, and the host's. */
    async #builtins(built: ReadonlyMap<string, DependencyBuild>): Promise<ReadonlySet<string>> {
        // take the closure's builds whose role is builtin
        const closure = await Promise.all(
            [...built].map(async ([name, build]) =>
                (await this.workspace.manifest(build.manifest)).role === "builtin" ? [name] : [],
            ),
        );
        const host = await Promise.all(
            this.workspace.host.map(
                async (image) => (await this.workspace.manifest(image.root)).package.name,
            ),
        );

        return new Set([...closure.flat(), ...host]);
    }

    /** Store every npm unit the workspace's units install, each once, letting every one settle. */
    async #storeInstalled(): Promise<void> {
        // open each unit's npm dependencies, then store their closures at once
        const directories = new Set(this.units.flatMap((unit) => [...unit.npm.values()]));
        const opened = await Promise.all(
            [...directories].map((directory) => this.workspace.npm.open(directory)),
        );
        const closure = new Set(opened.flatMap((unit) => unit.closure()));
        await settleAll([...closure].map((unit) => this.workspace.npm.store(unit)));
    }

    /** Attach a workspace unit's graph to its build, unless the build carries one. */
    async #attachUnitGraph(
        unit: WorkspaceUnit,
        build: DependencyBuild,
        units: ReadonlyMap<string, DependencyBuild>,
    ): Promise<void> {
        const unitPackage = await this.workspace.package(unit.directory);
        await unitPackage.attachGraph(build.manifest, units);
    }

    /** Read the versions the workspace's units were built at, by package name. */
    static #builtVersions(units: ReadonlyMap<string, DependencyBuild>): Record<string, Version> {
        return Object.fromEntries(
            [...units].map(([name, build]) => [name, Version.parse(build.package.version)]),
        );
    }

    /** Make an image of a unit's build with every build it runs with. */
    #image(
        unit: WorkspaceUnit,
        root: Digest,
        units: ReadonlyMap<string, DependencyBuild>,
    ): Promise<Digest> {
        const attributes = { "destack.package.name": unit.name };

        return this.#scope.span("destack.workspace.image", attributes, () =>
            this.#storeImage(unit, root, units),
        );
    }

    /** Link a unit's build on to the build each requirement resolves to, then store the image. */
    async #storeImage(
        unit: WorkspaceUnit,
        root: Digest,
        units: ReadonlyMap<string, DependencyBuild>,
    ): Promise<Digest> {
        // index the Destack builds the unit compiles against, apart from builtins
        const destack = new Map<string, Digest>();
        const builtins = new Set<string>();
        for (const [name, dependency] of Object.entries(await this.#inputs(unit, units))) {
            if ((await this.workspace.manifest(dependency.manifest)).role === "builtin") {
                builtins.add(name);
            } else {
                destack.set(name, dependency.manifest);
            }
        }

        // index the workspace units by build
        const members = new Map<Digest, WorkspaceUnit>([[root, unit]]);
        for (const member of this.#closureOf(unit)) {
            members.set(found(units, member.name).manifest, member);
        }
        const released = await this.#releaseLinks();

        // link each build from the root on to the build each of its requirements resolves to
        const index = {
            destack,
            builtins,
            members,
            released,
            installed: new Map<Digest, NpmUnit>(),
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

        // resolve each peer a unit's install left to its dependents from a build linking the unit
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

    /** Resolve a locked build's requirements: a release's from its image, else its installs. */
    async #links(
        digest: Digest,
        index: {
            readonly destack: ReadonlyMap<string, Digest>;
            readonly builtins: ReadonlySet<string>;
            readonly members: ReadonlyMap<Digest, WorkspaceUnit>;
            readonly released: Readonly<Record<Digest, Readonly<Record<string, Digest>>>>;
            readonly installed: Map<Digest, NpmUnit>;
        },
    ): Promise<Readonly<Record<string, Digest>>> {
        // find what the build is
        const release = index.released[digest];
        const unit = index.installed.get(digest);
        const links: Record<string, Digest> = {};

        // link a release's build
        if (release !== undefined) {
            return release;
        }
        // link an npm unit to what its build requires
        else if (unit !== undefined) {
            const manifest = await this.workspace.manifest(digest);
            const peers = Object.values(manifest.outputs).flatMap((output) =>
                Object.keys(output.peers),
            );
            for (const name of new Set([...Object.keys(manifest.requires), ...peers])) {
                const dependency = unit.dependencies.get(name);
                if (dependency !== undefined && !index.builtins.has(name)) {
                    links[name] = await this.#installed(dependency, index.installed);
                }
            }
        }
        // link a workspace unit to Destack builds and the npm packages it installs
        else {
            const member = present(index.members.get(digest), `the workspace unit of ${digest}`);
            const required = Object.keys((await this.workspace.manifest(digest)).requires);
            for (const name of required.filter((each) => !index.builtins.has(each))) {
                const directory = member.npm.get(name);
                const destack = index.destack.get(name);
                if (destack !== undefined) {
                    links[name] = destack;
                } else if (directory !== undefined) {
                    const dependency = await this.workspace.npm.open(directory);
                    links[name] = await this.#installed(dependency, index.installed);
                }
            }
        }

        return links;
    }

    /** Link a unit's missing peers to what a dependent links, or to the dependent itself. */
    async #peers(
        digest: Digest,
        builds: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>,
        dependents: readonly Digest[],
    ): Promise<Readonly<Record<string, Digest>>> {
        // find the peers of the unit's build its links leave out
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

    /** Store an npm unit's build once, recording which unit each stored build is. */
    async #installed(unit: NpmUnit, installed: Map<Digest, NpmUnit>): Promise<Digest> {
        const { manifest } = await this.workspace.npm.store(unit);
        installed.set(manifest, unit);

        return manifest;
    }

    /** Evaluate the root's declarations from source, on its members' and releases' builds. */
    async declarations(
        request: Omit<SourceOptions, "directory">,
    ): Promise<readonly DeclarationDescription[]> {
        // resolve members through the workspace, and releases through their builds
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

    /** Index the root's modules and tests from source, outside releases through their builds. */
    async index(
        request: Omit<SourceOptions, "directory">,
        declared: IndexedDeclarations,
    ): Promise<graph.Module[]> {
        // resolve members through the workspace, as its tests import their test layers, and outside releases through their builds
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

    /** Index the root for its build's primary runtime and attach its graph, unless it has one. */
    async attachGraph(
        manifest: Digest,
        units: ReadonlyMap<string, DependencyBuild>,
    ): Promise<void> {
        // leave a build that carries its graph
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

        // index the root at the versions it was built at, for the first primary runtime it ships
        const built = reader.manifest;
        const outputs = Object.values(built.outputs);
        const runtime = present(
            PRIMARY_RUNTIMES.find((each) => outputs.some((output) => output.runtime === each)),
            `a primary runtime ${this.root.name} ships`,
        );
        const version = Version.parse(PackageManifest.package(built).version);
        const versions = { ...WorkspacePackage.#builtVersions(units), [this.root.name]: version };
        const modules = await this.index({ runtime, versions }, declared);
        await store.attachGraph(manifest, modules);
    }

    /** Store every unit before the root for its runtimes, answering the root's compile inputs. */
    async storeDependencies(
        shared: WorkspaceUnitOptions,
    ): Promise<Record<string, DependencyRelease>> {
        const stored = await this.#storeEach(shared, this.#dependencies);

        return await this.#inputs(this.root, stored);
    }

    /** The units before the root. */
    get #dependencies(): readonly WorkspaceUnit[] {
        return this.units.filter((unit) => unit !== this.root);
    }

    /** Store some units, each with every output it ships, after the units it requires. */
    async #storeEach(
        shared: WorkspaceUnitOptions,
        units: readonly WorkspaceUnit[],
    ): Promise<ReadonlyMap<string, DependencyBuild>> {
        // let every started unit settle before refusing a failure
        const started = this.#startEach(shared, units);
        const built = await settleAll(
            [...started].map(async ([name, unit]) => [name, await unit] as const),
        );

        return new Map(built);
    }

    /** Start every unit's build at once, each after the units it requires, once per workspace. */
    #startEach(
        shared: WorkspaceUnitOptions,
        units: readonly WorkspaceUnit[],
    ): ReadonlyMap<string, Promise<DependencyBuild>> {
        // start each, as the pool leases compilers in turn
        const started = new Map<string, Promise<DependencyBuild>>();
        for (const unit of units) {
            const closure = this.#closureOf(unit).map((each) => each.name);
            const build = this.workspace.unitBuild(unit, shared, closure, () =>
                this.#storeUnit(unit, started, shared),
            );
            started.set(unit.name, build);
        }

        return started;
    }

    /** Take a unit's stored build of every output it ships, building it first when missing. */
    async #storeUnit(
        unit: WorkspaceUnit,
        started: ReadonlyMap<string, Promise<DependencyBuild>>,
        shared: WorkspaceUnitOptions,
    ): Promise<DependencyBuild> {
        // wait for the units it requires
        const required = new Map<string, DependencyBuild>();
        for (const name of this.#closureOf(unit).map((each) => each.name)) {
            required.set(name, await found(started, name));
        }
        const dependencies = await this.#inputs(unit, required);

        // take its stored build of every output it ships
        const outputs = outputsOf(unit.packageJson);
        const { isUnreleased = false, ...given } = shared;
        const options = await this.#options(unit, { ...given, outputs }, dependencies);
        const manifest = await this.#cachedPut(unit, options, isUnreleased);
        const built = PackageManifest.package(await this.workspace.manifest(manifest));

        // root the build as the unit's latest
        await this.#store.rootDirectory(unit.directory, new Set([manifest]));

        return { kind: "destack", package: built, manifest };
    }

    /** Take a unit's stored build, building it once and refusing sources edited meanwhile. */
    #cachedPut(
        unit: WorkspaceUnit,
        options: PackageBuildOptions,
        isUnreleased: boolean,
    ): Promise<Digest> {
        // build in the unit's span, its duration by how the cache answered
        let cache: BuildCacheOutcome["cache"] | undefined;
        const answered = () =>
            cache === undefined ? {} : { "destack.workspace.build.cache": cache };

        return this.#scope.span(
            "destack.workspace.build",
            { "destack.package.name": unit.name },
            async (span) => {
                // take the build, noting how the cache answered
                const cached = await this.#takeBuild(unit, options, isUnreleased);
                cache = cached.cache;
                span.setAttributes(answered());

                return cached.manifest;
            },
            { duration: { attributes: answered } },
        );
    }

    /** Key a unit by its sources as they read now, then take or build its build under the key. */
    async #takeBuild(
        unit: WorkspaceUnit,
        options: PackageBuildOptions,
        isUnreleased: boolean,
    ): Promise<BuildCacheOutcome> {
        // read the unit's sources as they read now, stamping unreleased source at this process's source version
        const sources = await this.workspace.checkout.identify(unit.directory, UNREAD_FILES);
        const given = WorkspacePackage.#versionsOf(options);
        const source = import.meta.destack.package.version;
        const versions = isUnreleased ? { ...given, [unit.name]: source } : given;
        const stamped = { ...options, versions };

        // read the declarations its sources and dependency builds evaluated to, as evaluating runs their code
        const { cache } = this.#store;
        const evaluation = await this.#evaluationKey(unit, options, sources, isUnreleased);
        const known = await cache.read(evaluation);

        // take the build of declarations evaluated before, compiling it once when missing
        if (known !== undefined) {
            const declarations = EVALUATED.parse(JSON.parse(new TextDecoder().decode(known)));
            const key = await this.#key(unit, options, sources, isUnreleased, declarations);

            return await cache.build(key, async () => {
                const compiled = await this.#compile(unit, stamped, sources, declarations);

                return compiled.manifest;
            });
        }
        // else evaluate and compile it in one request, keeping its declarations and its build
        else {
            const compiled = await this.#compile(unit, stamped, sources, undefined);
            const json = JSON.stringify(compiled.declarations);
            await cache.write(evaluation, new TextEncoder().encode(json));
            const { declarations, manifest } = compiled;
            const key = await this.#key(unit, options, sources, isUnreleased, declarations);
            await cache.set(key, { kind: "build", manifest });

            return { manifest, cache: "miss" };
        }
    }

    /** Compile a unit on declarations given, else evaluated with it, refusing changed source. */
    async #compile(
        unit: WorkspaceUnit,
        options: PackageBuildOptions,
        sources: Digest,
        declarations: readonly EvaluatedDeclaration[] | undefined,
    ): Promise<{
        readonly manifest: Digest;
        readonly declarations: readonly EvaluatedDeclaration[];
    }> {
        // compile it with the unit's compiler
        const compiled = await this.#use(unit, (compiler) => compiler.build(options, declarations));
        const { crypto } = this.#store.environment;
        const manifest = await BuildStore.digest(compiled.build.manifest, crypto);

        // refuse a build of sources that changed while it built
        const listed = await Checkout.list(unit.directory, this.#store.environment, "directory");
        if ((await listed.identify(unit.directory, UNREAD_FILES)) !== sources) {
            throw BuildError.of(
                "SOURCE_CONFLICT",
                `cannot build '${unit.name}': it changed while it built`,
            );
        }

        return { manifest, declarations: compiled.declarations };
    }

    /** List the units a unit requires, and theirs, each once. */
    #closureOf(unit: WorkspaceUnit): WorkspaceUnit[] {
        // walk the requirements once each
        const closure = new Map<string, WorkspaceUnit>();
        const pending = [...unit.requires];
        for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
            if (!closure.has(name)) {
                const required = found(this.#named, name);
                closure.set(name, required);
                pending.push(...required.requires);
            }
        }

        return [...closure.values()];
    }

    /** Read what a unit compiles against: the root builds of its builtins, units and releases. */
    async #inputs(
        unit: WorkspaceUnit,
        stored: ReadonlyMap<string, DependencyBuild>,
    ): Promise<Record<string, DependencyRelease>> {
        // take the releases, then each required unit's build
        const inputs = await this.#releaseRoots(unit);
        for (const each of this.#closureOf(unit)) {
            inputs[each.name] = found(stored, each.name);
        }

        return inputs;
    }

    /** Take the roots of the host's builtins and of the releases a unit's closure requires. */
    async #releaseRoots(unit: WorkspaceUnit): Promise<Record<string, DependencyRelease>> {
        // take the host's builtins, then each required release's root
        const releases = await this.#resolvedReleases();
        const inputs: Record<string, DependencyRelease> = {};
        for (const [name, release] of releases) {
            if (release.source === "host") {
                inputs[name] = release.root;
            }
        }
        for (const owner of [unit, ...this.#closureOf(unit)]) {
            for (const release of owner.releases) {
                inputs[release.name] = found(releases, release.name).root;
            }
        }

        return inputs;
    }

    /** List the npm releases a unit's npm dependencies image, which its key reads. */
    async #npmReleases(unit: WorkspaceUnit): Promise<string[]> {
        // open each npm dependency and list its closure's releases by name, version and integrity
        const releases = new Set<string>();
        for (const directory of unit.npm.values()) {
            for (const each of (await this.workspace.npm.open(directory)).closure()) {
                const { package: released, integrity } = each.release;
                releases.add(`${released.name}@${released.version} ${integrity}`);
            }
        }

        return [...releases].toSorted();
    }

    /** Read the versions a unit's compile releases its packages at, dependencies' then given. */
    static #versionsOf(options: PackageBuildOptions): Record<string, Version> {
        const built = Object.entries(options.dependencies).flatMap(([name, dependency]) =>
            dependency.kind === "destack"
                ? [[name, Version.parse(dependency.package.version)] as const]
                : [],
        );

        return { ...Object.fromEntries(built), ...options.versions };
    }

    /** Take a unit's build options on its dependencies, with the links of their images. */
    async #options(
        unit: WorkspaceUnit,
        request: WorkspaceBuildOptions,
        dependencies: Record<string, DependencyRelease>,
    ): Promise<PackageBuildOptions> {
        // release the unit at the workspace's version, which a version given for it replaces
        const { version } = this.workspace;
        const versions = {
            ...(version === undefined ? {} : { [unit.name]: version }),
            ...request.versions,
        };

        return {
            ...request,
            versions,
            members: this.#closureOf(unit).map((member) => member.name),
            directory: unit.directory,
            dependencies,
            links: await this.#releaseLinks(),
        };
    }

    /** Read the links of every release's image, the host's builtins among them, by build. */
    async #releaseLinks(): Promise<Readonly<Record<Digest, Readonly<Record<string, Digest>>>>> {
        const releases = [...(await this.#resolvedReleases()).values()];

        return Object.fromEntries(releases.flatMap(({ image }) => Object.entries(image.builds)));
    }

    /** Key a unit's build by its sources, toolchain and its dependencies' interfaces. */
    async #key(
        unit: WorkspaceUnit,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
        isUnreleased: boolean,
        declarations: readonly EvaluatedDeclaration[],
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
                kind: "unit",
                ...(await this.#sources(unit, options, checkout)),
                isUnreleased,
                interfaces: Object.fromEntries(interfaces),
                declarations: await Digest.json(declarations, this.#store.environment.crypto),
            },
            this.#store.environment.crypto,
        );
    }

    /** Key a unit's evaluation by its sources, its directory and its dependencies' whole builds. */
    async #evaluationKey(
        unit: WorkspaceUnit,
        options: Omit<PackageBuildOptions, "signal" | "timeout">,
        checkout: Digest,
        isUnreleased: boolean,
    ): Promise<Digest> {
        // key it by every dependency's build, as evaluating runs each one's code
        const dependencies = Object.entries(options.dependencies).map(
            ([name, dependency]) => [name, dependency.manifest] as const,
        );

        return await Digest.json(
            {
                kind: "evaluation",
                ...(await this.#sources(unit, options, checkout)),
                directory: unit.directory,
                isUnreleased,
                dependencies: Object.fromEntries(dependencies),
            },
            this.#store.environment.crypto,
        );
    }

    /** Read what a unit's build reads of its own: checkout, toolchain, outputs and release. */
    async #sources(
        unit: WorkspaceUnit,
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
                    : await this.#digestFile(resolve(unit.directory, options.configuration)),
            version: options.versions?.[unit.name] ?? null,
            npm: await this.#npmReleases(unit),
        };
    }

    /** Run work with a unit's compiler, reporting an undeclared failure as the unit's fault. */
    async #use<Result>(
        unit: WorkspaceUnit,
        work: (compiler: Compiler) => Promise<Result>,
    ): Promise<Result> {
        return await this.workspace.compilers.use(unit.directory, work).catch((cause: unknown) => {
            // keep a declared failure as it is
            if (DomainError.is(cause)) {
                throw cause;
            }
            // report any other as an internal fault of the unit's build
            else {
                throw BuildError.of("INVARIANT_BROKEN", `building '${unit.name}' failed`, {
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

/** Let every started job settle, as Cargo drains running jobs, then refuse the first failure. */
async function settleAll<Value>(started: readonly Promise<Value>[]): Promise<Value[]> {
    // wait for every job, then take the first failure
    const settled = await Promise.allSettled(started);
    const failed = settled.find((result) => result.status === "rejected");
    if (failed !== undefined) {
        throw failed.reason;
    }

    return settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}
