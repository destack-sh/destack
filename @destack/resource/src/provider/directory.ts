import { type FileSystem, FileSystemError, Pipe } from "@destack/environment";
import { canonicalize, Digest, schema } from "@destack/schema";
import type { ContentStore } from "./provider.ts";

/** A path below a directory, without empty, `.` or `..` segments and without backslashes. */
const DirectoryPath = schema
    .string()
    .regex(/^(?!\.{1,2}(?:\/|$))[^/\\\0]+(?:\/(?!\.{1,2}(?:\/|$))[^/\\\0]+)*$/u);

/** The files of a directory: the digest of each by its path. */
const snapshotSchema = schema.record(DirectoryPath, Digest);
/** The files of a directory: the digest of each by its path. */
export type DirectorySnapshot = schema.Infer<typeof snapshotSchema>;

/** Which files of a directory a snapshot copies. */
export interface DirectoryCopyOptions {
    /** The files and directories to copy, one after another. */
    readonly paths: readonly string[];
    /** Decide whether to copy a file by its path, all by default. */
    readonly filter?: (path: string) => boolean;
    /** The files whose content stays the same under their path, which are not read again. */
    readonly known?: DirectorySnapshot;
}

/** The files of a directory: the digest of each by its path. */
export const DirectorySnapshot = Object.assign(snapshotSchema, {
    /** Store a snapshot. */
    write(store: Pick<ContentStore, "write">, snapshot: DirectorySnapshot): Promise<Digest> {
        return store.write(new Blob([canonicalize(snapshot)]).stream());
    },

    /** Read a snapshot from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<DirectorySnapshot> {
        const chunks = await Array.fromAsync(store.read(digest), (chunk) => new Uint8Array(chunk));
        const text = await new Blob(chunks).text();

        return snapshotSchema.parse(JSON.parse(text));
    },

    /**
     * Copy a directory's files into a store while others write to it.
     *
     * Each path is listed again until it has no new file, as a file may move while it is read.
     */
    async copy(
        directory: string,
        files: FileSystem,
        store: Pick<ContentStore, "write">,
        { paths, filter = () => true, known = {} }: DirectoryCopyOptions,
    ): Promise<DirectorySnapshot> {
        const copied: DirectorySnapshot = {};
        for (const path of paths) {
            let isChanged = true;
            while (isChanged) {
                // list the files that are new
                const listed = await listFiles(directory, path, files);
                const added = listed.filter((each) => copied[each] === undefined && filter(each));
                isChanged = added.length > 0;

                // copy them, passing over one that is gone
                for (const each of added) {
                    const digest =
                        known[each] ?? (await copyFile(files.join(directory, each), files, store));
                    if (digest !== undefined) {
                        copied[each] = digest;
                    }
                }
            }
        }

        return copied;
    },

    /** Write a snapshot's files into a directory, on the disk once it returns. */
    async place(
        snapshot: DirectorySnapshot,
        directory: string,
        files: FileSystem,
        store: Pick<ContentStore, "batch">,
    ): Promise<void> {
        // create the directories
        const paths = Object.keys(snapshot);
        const directories = new Set(
            paths.map((path) => files.join(directory, ...path.split("/").slice(0, -1))),
        );
        for (const each of directories) {
            await files.mkdir(each, { recursive: true });
        }

        // write each content to its paths
        const placed = Map.groupBy(Object.entries(snapshot), ([, digest]) => digest);
        for await (const { digest, body } of store.batch([...placed.keys()])) {
            const targets = (placed.get(digest) ?? []).map(([path]) => files.join(directory, path));
            const [first, ...others] = targets;
            if (first === undefined) {
                continue;
            }
            await using file = await files.open(first, {
                write: true,
                create: true,
                truncate: true,
            });
            await Pipe.to(body, file.writable());
            for (const other of others) {
                await files.copyFile(first, other);
            }
            for (const target of targets) {
                await files.sync(target);
            }
        }

        // write the entries of the directories
        for (const each of [...directories, directory]) {
            await files.sync(each);
        }
    },
});

/** List the files at a path below a directory, in order. */
async function listFiles(directory: string, path: string, files: FileSystem): Promise<string[]> {
    try {
        // take a file as it is, and the files of a directory
        const root = files.join(directory, path);
        const { kind } = await files.stat(root);
        const entries =
            kind === "directory" ? await files.readDirectory(root, { recursive: true }) : [];

        return kind === "file"
            ? [path]
            : entries
                  .filter((entry) => entry.kind === "file")
                  .map((entry) => `${path}/${entry.name}`)
                  .toSorted();
    } catch (error) {
        if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
            return [];
        }
        throw error;
    }
}

/** Store a file, absent for one that is gone. */
async function copyFile(
    path: string,
    files: FileSystem,
    store: Pick<ContentStore, "write">,
): Promise<Digest | undefined> {
    try {
        await using file = await files.open(path, { read: true });

        return await store.write(file.readable());
    } catch (error) {
        if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
            return undefined;
        }
        throw error;
    }
}
