import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import type { FileSystem } from "../file/file.ts";
import { FileSystemError } from "../file/error.ts";

/** The characters a key keeps in its entry's name, every other one written as `_`. */
const ENTRY_CHARACTERS = /[^a-zA-Z0-9._-]/gu;

/** A simulation's durable state at a time: its seed, its clock, and what each mount wrote. */
const image = schema.object({
    /** The seed of the world that was imaged. */
    seed: schema.number(),
    /** The world's time when it was imaged, in UTC epoch milliseconds. */
    time: schema.number(),
    /** What each mount wrote, by its name. */
    mounts: schema.record(schema.string(), schema.json()),
});

/** A build that failed in a store's run, which later reads in that run fail with at once. */
const ImageFailure = schema.object({
    /** When the store that failed was opened. */
    openedAt: schema.number(),
    /** Why it failed. */
    message: schema.string(),
});

/** A simulation's durable state at a time. */
export const SimulationImage = Object.assign(image, {
    /** Open a store of images by key on disk, shared across processes, built once under a lock. */
    store(disk: {
        /** The directory the images live below. */
        readonly directory: string;
        /** The files the directory lives on. */
        readonly files: FileSystem;
        /** When the store was opened, which marks the builds that failed in this opening. */
        readonly openedAt: number;
        /** The process id written to the build lock file so waiting runs can name its holder. */
        readonly pid?: number;
        /** Optional callback notified when this process waits on a held build lock. */
        readonly onWait?: (message: string) => void;
    }): SimulationImageStore {
        // read each image from disk once per process, built under its lock by one process
        const built = new Map<string, Promise<SimulationImage>>();

        return {
            directory: disk.directory,
            image: async (key, build) => {
                // read it once per process, forgetting a failed read
                const known = built.get(key) ?? readOrBuild(key, build, disk);
                built.set(key, known);
                known.catch(() => built.delete(key));

                return known;
            },
        };
    },
});
/** A simulation's durable state at a time. */
export type SimulationImage = schema.Infer<typeof image>;

/** A store of simulation images by key. */
export interface SimulationImageStore {
    /** The directory the images live below. */
    readonly directory: string;
    /** Read the image of a key, building it below a directory of its own the first time. */
    readonly image: (
        key: string,
        build: (directory: string) => Promise<SimulationImage>,
    ) => Promise<SimulationImage>;
}

/** Read a key's image from disk, else build it once while holding its lock. */
async function readOrBuild(
    key: string,
    build: (directory: string) => Promise<SimulationImage>,
    disk: {
        readonly directory: string;
        readonly files: FileSystem;
        readonly openedAt: number;
        readonly pid?: number;
        readonly onWait?: (message: string) => void;
    },
): Promise<SimulationImage> {
    // read a built image, one builder at a time otherwise
    const { files, openedAt, pid, onWait } = disk;
    const entry = `${disk.directory}/${entryOf(key)}`;
    const record = `${entry}.json`;
    const read = async () =>
        (await files.exists(record))
            ? image.parse(JSON.parse(await files.readTextFile(record)))
            : undefined;
    const found = await read();
    if (found !== undefined) {
        return found;
    }

    // acquire the build lock, naming the holding pid when another process already holds it
    const lockPath = `${entry}.build`;
    let acquired = await files.tryLock(lockPath, "exclusive");
    if (acquired === undefined) {
        const holder = (
            (await files.readTextFile(lockPath).catch(FileSystemError.absent)) ?? ""
        ).trim();
        const detail = holder === "" ? "" : ` (held by pid ${holder})`;
        onWait?.(`waiting on image lock '${key}'${detail}`);
        acquired = await files.lock(lockPath, "exclusive");
    }
    await using _building = acquired;
    if (pid !== undefined) {
        await files.writeTextFile(lockPath, `${String(pid)}\n`);
    }
    const rebuilt = await read();
    if (rebuilt !== undefined) {
        return rebuilt;
    }

    // fail at once with a build's failure earlier in this opening, as its inputs are the same
    const failure = `${entry}.failed`;
    const text = await files.readTextFile(failure).catch(FileSystemError.absent);
    if (text !== undefined) {
        const failed = ImageFailure.parse(JSON.parse(text));
        if (failed.openedAt === openedAt) {
            throw new Error(`building image '${key}' failed: ${failed.message}`);
        }
    }

    // build it into a fresh directory, recording a failure for this opening's other reads
    try {
        await files.remove(entry, { recursive: true, force: true });
        await files.mkdir(entry, { recursive: true });
        const built = await build(entry);
        await files.writeTextFile(`${record}.building`, JSON.stringify(built));
        await files.rename(`${record}.building`, record);

        return built;
    } catch (error) {
        const message = Failure.message(error);
        await files.writeTextFile(failure, JSON.stringify({ openedAt, message }));
        throw error;
    }
}

/** Name a key's entry with the characters a file name keeps. */
function entryOf(key: string): string {
    return key.replaceAll(ENTRY_CHARACTERS, "_");
}
