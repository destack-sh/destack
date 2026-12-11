import type { FileSystem } from "@destack/environment";
import { dirname, join, resolve } from "node:path";
import { schema } from "@destack/schema";

/** The file Bun records a workspace's resolutions in, at the workspace root. */
const LOCKFILE = "bun.lock";

/** The entry marking a Git working tree's root, a directory or, in a linked worktree, a file. */
const GIT_ENTRY = ".git";

/** The dependency specifiers of one dependency group, by name. */
const Specifiers = schema.record(schema.string(), schema.string()).exactOptional();

/** A workspace member as the lockfile records it. */
const LockedWorkspace = schema
    .object({
        name: schema.string().exactOptional(),
        dependencies: Specifiers,
        devDependencies: Specifiers,
        peerDependencies: Specifiers,
        optionalDependencies: Specifiers,
    })
    .strip();
/** A workspace member as the lockfile records it. */
export type LockedWorkspace = schema.Infer<typeof LockedWorkspace>;

/** A registry release: its release, its tarball location, its metadata and its integrity. */
const LockedRelease = schema.tuple([
    schema.string(),
    schema.string(),
    schema.json(),
    schema.string(),
]);
/** A registry release: its release, its tarball location, its metadata and its integrity. */
export type LockedRelease = schema.Infer<typeof LockedRelease>;

/** A resolved package: a registry release, or a workspace or linked one by its release alone. */
const LockedPackage = schema.union([
    LockedRelease,
    schema.tuple([schema.string(), schema.json().exactOptional()]),
]);
/** A resolved package: a registry release, or a workspace or linked one by its release alone. */
export type LockedPackage = schema.Infer<typeof LockedPackage>;

/** The fields of a lockfile that workspaces and builds read. */
const LockfileText = schema
    .object({
        lockfileVersion: schema.number(),
        workspaces: schema.record(schema.string(), LockedWorkspace),
        packages: schema.record(schema.string(), LockedPackage),
    })
    .strip();

/** A lockfile's whole text: its resolved packages, and every other field as written. */
const LockfileRecord = schema.looseObject({
    packages: schema.record(schema.string(), LockedPackage),
});

/** A Bun lockfile: the workspace members and resolved packages it records at its workspace root. */
export class BunLockfile {
    /** The absolute directory with the lockfile. */
    readonly directory: string;
    /** The lockfile format version. */
    readonly version: number;
    /** The workspace members by directory, with the root as "". */
    readonly workspaces: Readonly<Record<string, LockedWorkspace>>;
    /** The resolved packages by their key in the dependency tree. */
    readonly packages: Readonly<Record<string, LockedPackage>>;

    /** Store a parsed lockfile. */
    private constructor(directory: string, text: schema.Infer<typeof LockfileText>) {
        // store the fields the readers use
        this.directory = directory;
        this.version = text.lockfileVersion;
        this.workspaces = text.workspaces;
        this.packages = text.packages;
    }

    /** Read the nearest lockfile in a directory or above it, absent without one. */
    static async read(directory: string, files: FileSystem): Promise<BunLockfile | undefined> {
        // locate the nearest lockfile
        const root = await BunLockfile.locate(directory, files);
        if (root === undefined) {
            return undefined;
        }

        // parse its text, which has trailing commas
        const text = await files.readTextFile(join(root, LOCKFILE));

        return new BunLockfile(root, LockfileText.parse(JSON.parse(dropTrailingCommas(text))));
    }

    /** List the registry releases, by their key in the dependency tree. */
    releases(): (readonly [string, LockedRelease])[] {
        return Object.entries(this.packages).flatMap(([key, entry]) => {
            // take the entries of a registry release, leaving workspace and linked packages
            const release = LockedRelease.safeParse(entry);

            return release.success ? [[key, release.data] as const] : [];
        });
    }

    /** Remove some scopes' registry packages from the lockfile, so installs resolve them again. */
    async unlock(scopes: readonly string[], files: FileSystem): Promise<void> {
        // read the whole text with every field
        const path = join(this.directory, LOCKFILE);
        const text = LockfileRecord.parse(
            JSON.parse(dropTrailingCommas(await files.readTextFile(path))),
        );

        // write it without the registry packages of the scopes, leaving linked members
        const packages = Object.entries(text.packages).filter(
            ([, [release, address]]) =>
                address === undefined || !scopes.some((scope) => release.startsWith(`${scope}/`)),
        );
        const unlocked = { ...text, packages: Object.fromEntries(packages) };
        await files.writeTextFile(path, `${JSON.stringify(unlocked, null, 2)}\n`);
    }

    /** Find the nearest directory with a lockfile within its Git working tree. */
    static async locate(directory: string, files: FileSystem): Promise<string | undefined> {
        for (let current = resolve(directory); ; current = dirname(current)) {
            // take the directory's lockfile
            if (await files.exists(join(current, LOCKFILE))) {
                return current;
            }
            // stop at the working tree's root, else at the filesystem's
            else if (
                (await files.exists(join(current, GIT_ENTRY))) ||
                dirname(current) === current
            ) {
                return undefined;
            }
        }
    }
}

/** Drop the trailing commas Bun writes into lockfiles, matching strings whole to leave theirs. */
function dropTrailingCommas(text: string): string {
    return text.replaceAll(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/gu, "$1");
}
