import { dirname, join, relative, resolve, sep } from "node:path";
import { type FileSystem, FileSystemError } from "@destack/environment";
import { BuildError } from "../error/index.ts";
import { DependencyName, NpmRelease, PackageJson } from "@destack/package";
import { BunLockfile, type LockedPackage } from "@destack/check/bun";
import { PackageLocator } from "@destack/package/locator";
import { schema, type Version } from "@destack/schema";

/** The dependencies a package.json declares. */
const DependencyManifest = schema.looseObject({
    dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    peerDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    optionalDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The release an installed package.json names, which an unreleased workspace package lacks. */
const InstalledPackage = schema.looseObject({
    name: schema.string(),
    version: schema.string().exactOptional(),
});
/** The release an installed package.json names. */
type InstalledPackage = schema.Infer<typeof InstalledPackage>;

/** A package.json release, absent from a subpath manifest that only configures modules. */
export const ReleasedPackage = schema.looseObject({
    name: schema.string(),
    version: schema.string().exactOptional(),
});

/** The lockfile format version whose package records dependency resolution reads. */
const LOCKFILE_VERSION = 2;

/** Link the nearest installed dependency directory into an isolated compiler directory. */
export async function linkDependencies(
    source: string,
    destination: string,
    files: FileSystem,
): Promise<void> {
    // link the nearest installed dependency tree above the package
    for (const directory of ancestors(source)) {
        const path = join(directory, "node_modules");
        if (await isDirectory(path, files)) {
            await files.symlink(path, join(destination, "node_modules"));

            return;
        }
    }
}

/** Locate the named package containing a resolved module, at the version a build releases. */
export async function modulePackage(
    directory: string,
    versions: Readonly<Record<string, Version>>,
    files: FileSystem,
): Promise<{ directory: string; name: string; version: string }> {
    // find the nearest manifest of a release, passing subpath manifests
    for (const current of ancestors(directory)) {
        const manifest = await readJson(join(current, "package.json"), files);
        const metadata = ReleasedPackage.safeParse(manifest);
        if (metadata.success) {
            const version = PackageLocator.release(
                current,
                metadata.data,
                versions,
                import.meta.destack.package.version,
            );

            return { directory: current, name: metadata.data.name, version };
        }
    }

    throw BuildError.of(
        "DEPENDENCY_INVALID",
        `module '${directory}' is invalid: it has no package declaration`,
    );
}

/** Read the npm releases the nearest Bun lockfile locks, by release and by import name. */
export async function readDependencies(
    directory: string,
    files: FileSystem,
    lockfile?: BunLockfile,
): Promise<Record<string, NpmRelease>> {
    // read the authored dependency names, and resolve none for a package that declares none
    directory = resolve(directory);
    const declaration = DependencyManifest.parse(
        JSON.parse(await files.readTextFile(join(directory, "package.json"))),
    );
    const names = new Set(PackageJson.runtimeDependencies(declaration));
    if (names.size === 0) {
        return {};
    }

    // locate the lockfile without changing the selected releases
    const lock =
        lockfile === undefined
            ? await readLockfile(directory, files)
            : requireLockfileVersion(lockfile);
    const dependencies = readLockedReleases(lock);

    // associate authored import names, including npm aliases, with their installed releases
    for (const name of names) {
        DependencyName.parse(name);
        const installed = await readInstalledPackage(name, directory, files);
        if (installed?.version === undefined) {
            continue;
        }
        const release = dependencies[`${installed.name}@${installed.version}`];
        if (release) {
            dependencies[name] = release;
        }
    }

    return dependencies;
}

/** Read every npm release a lockfile locks, by `name@version`. */
export function readLockedReleases(lockfile: BunLockfile): Record<string, NpmRelease> {
    // combine registry locations with locked release integrity
    const releases: Record<string, NpmRelease> = {};
    for (const [id, entry] of Object.entries(requireLockfileVersion(lockfile).packages)) {
        const release = readLockedRelease(id, entry);
        if (release === undefined) {
            continue;
        }
        const key = `${release.package.name}@${release.package.version}`;
        const existing = releases[key];
        if (existing && JSON.stringify(existing) !== JSON.stringify(release)) {
            throw BuildError.of(
                "LOCKFILE_INVALID",
                `locked dependency '${key}' is invalid: it conflicts with another lock`,
            );
        }
        releases[key] = release;
    }

    return releases;
}

/** Read a locked registry release, absent for a workspace package. */
function readLockedRelease(id: string, entry: LockedPackage): NpmRelease | undefined {
    // identify the release, leaving workspace packages to their sources
    const [release, location, , integrity] = entry;
    const separator = release.indexOf("@", 1);
    const name = release.slice(0, separator);
    const version = release.slice(separator + 1);
    if (version.startsWith("workspace:")) {
        return undefined;
    }
    if (separator < 1 || integrity === undefined || integrity === "") {
        throw BuildError.of(
            "LOCKFILE_INVALID",
            `locked dependency '${id}' is invalid: it is not supported`,
        );
    }

    // read the registry from the full tarball URL that Bun stores for other registries
    const suffix = `/${name}/-/`;
    let registry = "https://registry.npmjs.org/";
    if (location !== undefined && location !== "") {
        const position = location.indexOf(suffix);
        if (position < 0) {
            throw BuildError.of(
                "LOCKFILE_INVALID",
                `registry location '${location}' is invalid: it is not supported`,
            );
        }
        registry = location.slice(0, position + 1);
    }

    return NpmRelease.parse({
        package: { name, version },
        registry,
        integrity,
    });
}

/** Locate an installed dependency using Node's ancestor-directory lookup. */
async function readInstalledPackage(
    name: string,
    directory: string,
    files: FileSystem,
): Promise<InstalledPackage | undefined> {
    // read the nearest installed manifest of the dependency
    for (const current of ancestors(directory)) {
        const path = join(current, "node_modules", name, "package.json");
        const manifest = await readJson(path, files);
        if (manifest !== undefined) {
            return InstalledPackage.parse(manifest);
        }
    }

    return undefined;
}

/** Name a file by its path below a directory, with forward slashes. */
export function relativePath(directory: string, file: string): string {
    return relative(directory, file).split(sep).join("/");
}

/** Report whether a compiler file is a package module: below the root, outside node_modules. */
export function isAuthored(root: string, file: string): boolean {
    // compare the forward-slash paths the compiler reports by prefix
    const prefix = `${root.replaceAll(sep, "/").replace(/\/$/u, "")}/`;
    const path = file.replaceAll(sep, "/");

    return path.startsWith(prefix) && !path.includes("/node_modules/", prefix.length - 1);
}

/** Read the nearest Bun lockfile used by the source package, refusing other formats. */
export async function readLockfile(directory: string, files: FileSystem): Promise<BunLockfile> {
    const lockfile = await readLockfileMaybe(directory, files);
    if (lockfile === undefined) {
        throw BuildError.of(
            "LOCKFILE_INVALID",
            "lockfile is invalid: the package has no Bun lockfile",
        );
    }

    return lockfile;
}

/** Read a package's lockfile in the supported format, none when the package has none. */
export async function readLockfileMaybe(
    directory: string,
    files: FileSystem,
): Promise<BunLockfile | undefined> {
    const lockfile = await BunLockfile.read(directory, files);

    return lockfile === undefined ? undefined : requireLockfileVersion(lockfile);
}

/** Require a lockfile in the format the package records follow. */
function requireLockfileVersion(lockfile: BunLockfile): BunLockfile {
    if (lockfile.version !== LOCKFILE_VERSION) {
        throw BuildError.of(
            "LOCKFILE_INVALID",
            `lockfile version '${lockfile.version}' of Bun is invalid: it is not supported`,
        );
    }

    return lockfile;
}

/** List a directory and each directory above it, up to the filesystem root. */
function* ancestors(directory: string): Generator<string> {
    for (let current = resolve(directory); ; current = dirname(current)) {
        yield current;
        if (dirname(current) === current) {
            return;
        }
    }
}

/** Read a file's text, absent for a missing file. */
async function readText(path: string, files: FileSystem): Promise<string | undefined> {
    try {
        return await files.readTextFile(path);
    } catch (error) {
        if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
            throw error;
        }

        return undefined;
    }
}

/** Read a JSON file, absent for a missing file. */
async function readJson(path: string, files: FileSystem): Promise<unknown> {
    const text = await readText(path, files);

    return text === undefined ? undefined : JSON.parse(text);
}

/** Report whether a path is an existing directory. */
async function isDirectory(path: string, files: FileSystem): Promise<boolean> {
    try {
        return (await files.stat(path)).kind === "directory";
    } catch (error) {
        if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
            throw error;
        }

        return false;
    }
}
