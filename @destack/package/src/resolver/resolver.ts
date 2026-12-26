import { createRequire } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import { type FileSystem, FileSystemError } from "@destack/environment";
import { fileURLToPath } from "node:url";
import { present, schema, type Version } from "@destack/schema";
import { Definition, type PackageDefinition, PackageRole } from "../definition/definition.ts";
import { DependencyName, PackageName } from "../definition/package.ts";
import { PackageError } from "../error/error.ts";

/** The account whose builtins and libraries make up the engine, as Destack publishes them. */
const ENGINE_HANDLE = "destack";

/** The name and version fields of a package.json. */
const Manifest = schema.looseObject({
    name: schema.string().exactOptional(),
    version: schema.string().exactOptional(),
});

/** The workspace patterns of a package.json. */
const WorkspaceManifest = schema.looseObject({
    workspaces: schema.array(schema.string()).exactOptional(),
});

/** The package containing a module, as Node scopes it: the nearest package.json with a name. */
export interface PackageLocation {
    /** The directory of the package.json. */
    readonly directory: string;
    /** The name the package.json gives. */
    readonly name: string;
    /** The version it resolves at: an installed release's own, else the one given its source. */
    readonly version: string;
}

/** How a resolver finds packages and versions their sources. */
export interface ResolverOptions {
    /** The directories of the engine's packages by name, which every importer resolves to. */
    readonly packages?: ReadonlyMap<string, string>;
    /** The versions source packages resolve at, by name. */
    readonly versions?: Readonly<Record<string, Version>>;
    /** The version of every other source package, usually the process's own. */
    readonly source: Version;
}

/** Finds packages and modules: the engine's for every importer, else as Node finds them. */
export class Resolver {
    /** The files the packages are read from. */
    readonly files: FileSystem;
    /** The directories of the engine's packages by name, which every importer resolves to. */
    readonly packages: ReadonlyMap<string, string>;
    /** The versions source packages resolve at, by name. */
    readonly versions: Readonly<Record<string, Version>>;
    /** The version of every other source package. */
    readonly source: Version;
    /** The directory of each package name, by requesting directory, pending or found. */
    readonly #directories = new Map<string, Promise<string | undefined>>();
    /** The name each directory's package.json declares, pending or read. */
    readonly #names = new Map<string, Promise<string | undefined>>();
    /** The package containing each directory, pending or found. */
    readonly #scopes = new Map<string, Promise<PackageLocation | undefined>>();
    /** The definition of each package directory, absent without a destack.json. */
    readonly #definitions = new Map<string, Promise<PackageDefinition | undefined>>();

    /** Find packages in files, the engine's for every importer. */
    constructor(files: FileSystem, options: ResolverOptions) {
        // keep the files, the engine's packages and the versions
        this.files = files;
        this.packages = options.packages ?? new Map();
        this.versions = options.versions ?? {};
        this.source = options.source;
    }

    /** Open the engine's resolver: the builtins and libraries this code runs with. */
    static async host(
        files: FileSystem,
        source: Version,
        versions: Readonly<Record<string, Version>> = {},
    ): Promise<Resolver> {
        // take the source workspace, else the distribution's node_modules holding this package
        const directory = dirname(fileURLToPath(import.meta.url));
        const marker = `${sep}node_modules${sep}`;
        const installed = directory.lastIndexOf(marker);
        const packages =
            installed < 0
                ? await Resolver.members(directory, files)
                : await Resolver.installed(
                      directory.slice(0, installed + marker.length - 1),
                      files,
                  );

        return await Resolver.engine(
            present(packages, "the host's workspace"),
            files,
            source,
            versions,
        );
    }

    /** Open the engine's resolver among packages: the engine account's builtins and libraries. */
    static async engine(
        packages: ReadonlyMap<string, string>,
        files: FileSystem,
        source: Version,
        versions: Readonly<Record<string, Version>> = {},
    ): Promise<Resolver> {
        // keep the engine account's Destack packages, leaving its apps
        const resolver = new Resolver(files, { source });
        const engine = new Map<string, string>();
        for (const [name, directory] of packages) {
            const definition = await resolver.definition(directory);
            const isEngine =
                PackageName.split(name).handle === ENGINE_HANDLE &&
                definition !== undefined &&
                PackageRole.isEngine(definition.role);
            if (isEngine) {
                engine.set(name, directory);
            }
        }

        return new Resolver(files, { packages: engine, versions, source });
    }

    /** List the Destack packages installed in a node_modules directory, by name. */
    static async installed(directory: string, files: FileSystem): Promise<Map<string, string>> {
        // list each package and each scope's packages
        const candidates: string[] = [];
        for (const entry of await files.readDirectory(directory)) {
            const path = join(directory, entry.name);
            // take a scope's packages
            if (entry.name.startsWith("@")) {
                const scoped = await files.readDirectory(path);
                candidates.push(...scoped.map((each) => join(path, each.name)));
            }
            // take a package
            else if (!entry.name.startsWith(".")) {
                candidates.push(path);
            }
        }

        // take each Destack package by its name
        const packages = new Map<string, string>();
        for (const candidate of candidates) {
            const isDestack = await files.exists(join(candidate, "destack.json"));
            if (isDestack) {
                packages.set(relative(directory, candidate).split(sep).join("/"), candidate);
            }
        }

        return packages;
    }

    /** List the members of the workspace enclosing a directory by name, absent outside one. */
    static async members(
        directory: string,
        files: FileSystem,
    ): Promise<Map<string, string> | undefined> {
        // find the workspace root above the directory
        let root = directory;
        let patterns = await Resolver.#patterns(root, files);
        while (patterns === undefined && dirname(root) !== root) {
            root = dirname(root);
            patterns = await Resolver.#patterns(root, files);
        }
        if (patterns === undefined) {
            return undefined;
        }

        // take each named member
        const packages = new Map<string, string>();
        for (const member of await Resolver.#members(root, patterns, files)) {
            const text = await files
                .readTextFile(join(member, "package.json"))
                .catch(FileSystemError.absent);
            const name = text === undefined ? undefined : Manifest.parse(JSON.parse(text)).name;
            if (name !== undefined) {
                packages.set(name, member);
            }
        }

        return packages;
    }

    /** Take the path a specifier resolves from: an engine package's manifest, else the importer. */
    from(specifier: string, importer: string): string {
        const isBare = DependencyName.isBare(specifier);
        const root = isBare ? this.packages.get(DependencyName.of(specifier)) : undefined;

        return root === undefined ? importer : join(root, "package.json");
    }

    /** Resolve a specifier a module imports to its file, absent where no package provides it. */
    async resolve(specifier: string, from: string): Promise<string | undefined> {
        // resolve through the package's own exports, as it imports itself
        const directory = await this.directory(DependencyName.of(specifier), from);

        return directory === undefined
            ? undefined
            : createRequire(join(directory, "package.json")).resolve(specifier);
    }

    /** Find a package's directory: the engine's, else its own ancestor or its installation. */
    directory(name: string, from: string): Promise<string | undefined> {
        // answer no directory for a module named by a host's scheme, such as node:path or bun:sqlite
        if (name === "bun" || name.startsWith("node:") || name.startsWith("bun:")) {
            return Promise.resolve(undefined);
        }

        // answer a directory asked before, else look it up once
        const key = `${from}\0${name}`;
        let found = this.#directories.get(key);
        if (found === undefined) {
            found = this.#lookUp(name, from);
            this.#directories.set(key, found);
        }

        return found;
    }

    /** Find the package containing a directory, stopping at installations and the root. */
    package(directory: string): Promise<PackageLocation | undefined> {
        // answer a directory asked before, else look it up once
        let found = this.#scopes.get(directory);
        if (found === undefined) {
            found = this.#scope(directory);
            this.#scopes.set(directory, found);
        }

        return found;
    }

    /** Read a package's definition once, absent without a destack.json or for a workspace root. */
    definition(directory: string): Promise<PackageDefinition | undefined> {
        // read the definition once
        let definition = this.#definitions.get(directory);
        if (definition === undefined) {
            const path = join(directory, "destack.json");
            definition = this.files
                .readTextFile(path)
                .catch(FileSystemError.absent)
                .then((text) =>
                    text === undefined
                        ? undefined
                        : Definition.package(Definition.read(text, path)),
                );
            this.#definitions.set(directory, definition);
        }

        return definition;
    }

    /** Read the nearest package.json with a name at or above a directory. */
    async #scope(directory: string): Promise<PackageLocation | undefined> {
        // stop at dependency installations and the filesystem root
        if (basename(directory) === "node_modules" || dirname(directory) === directory) {
            return undefined;
        }

        // take a named manifest, else continue with the parent directory
        const text = await this.files
            .readTextFile(join(directory, "package.json"))
            .catch(FileSystemError.absentOrDenied);
        const manifest = text === undefined ? undefined : Manifest.parse(JSON.parse(text));
        if (manifest?.name === undefined) {
            return await this.package(dirname(directory));
        }

        // take the version given an engine package or a source, else the one its installation wrote
        const isInstalled = directory.split(sep).includes("node_modules");
        const isEngine =
            this.packages.get(manifest.name) === directory &&
            this.versions[manifest.name] !== undefined;
        const version = isInstalled && !isEngine ? manifest.version : this.version(manifest.name);
        if (version === undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `'${join(directory, "package.json")}' is invalid: missing version of an installed package`,
            );
        }

        return { directory, name: manifest.name, version };
    }

    /** Read the version a source package resolves at. */
    version(name: string): Version {
        return this.versions[name] ?? this.source;
    }

    /** Look a package's directory up in the engine's, else from a directory towards the root. */
    async #lookUp(name: string, from: string): Promise<string | undefined> {
        return this.packages.get(name) ?? (await this.#installed(name, from));
    }

    /** Look an installed package's directory up from a directory towards the filesystem root. */
    async #installed(name: string, from: string): Promise<string | undefined> {
        // accept the package containing the directory
        const installed = join(from, "node_modules", name);
        if ((await this.#name(from)) === name) {
            return from;
        }

        // accept an installation of the package
        if (await this.#isInstalled(join(installed, "package.json"))) {
            return this.files.realPath(installed);
        }
        // continue with the parent directory up to the filesystem root
        else if (dirname(from) !== from) {
            return this.directory(name, dirname(from));
        }
        // stop at the filesystem root
        else {
            return undefined;
        }
    }

    /** Report whether a manifest exists, an unreadable directory having none as in Node. */
    async #isInstalled(manifest: string): Promise<boolean> {
        try {
            return await this.files.exists(manifest);
        } catch (error) {
            // read a directory the process cannot open as without the manifest
            if (FileSystemError.is(error, "PERMISSION_DENIED")) {
                return false;
            }
            throw error;
        }
    }

    /** Read the name in a directory's package.json once, or nothing without one. */
    #name(directory: string): Promise<string | undefined> {
        // read the manifest once
        let name = this.#names.get(directory);
        if (name === undefined) {
            name = this.files
                .readTextFile(join(directory, "package.json"))
                .catch(FileSystemError.absentOrDenied)
                .then((text) =>
                    text === undefined ? undefined : Manifest.parse(JSON.parse(text)).name,
                );
            this.#names.set(directory, name);
        }

        return name;
    }

    /** Read the workspace patterns of a directory's package.json, absent without any. */
    static async #patterns(directory: string, files: FileSystem): Promise<string[] | undefined> {
        const text = await files
            .readTextFile(join(directory, "package.json"))
            .catch(FileSystemError.absent);

        return text === undefined
            ? undefined
            : WorkspaceManifest.parse(JSON.parse(text)).workspaces;
    }

    /** List the member directories a workspace's patterns match, one star per segment. */
    static async #members(
        root: string,
        patterns: readonly string[],
        files: FileSystem,
    ): Promise<string[]> {
        const members: string[] = [];
        for (const pattern of patterns) {
            // expand the pattern segment by segment
            let directories = [root];
            for (const segment of pattern.split("/")) {
                const next: string[] = [];
                for (const parent of directories) {
                    // take a plain segment as it is
                    if (segment !== "*") {
                        next.push(join(parent, segment));
                    }
                    // take every folder for a star
                    else {
                        const entries = await files
                            .readDirectory(parent)
                            .catch(FileSystemError.absent);
                        next.push(
                            ...(entries ?? [])
                                .filter((entry) => entry.kind === "directory")
                                .map((entry) => join(parent, entry.name)),
                        );
                    }
                }
                directories = next;
            }
            members.push(...directories);
        }

        return members;
    }
}
