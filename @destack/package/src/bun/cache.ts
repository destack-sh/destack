import { dirname, join } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { type Digest, Uuid } from "@destack/schema";
import type { TransformCache } from "../build/build.ts";

/** How long the cache writes to one generation, a week, so an unused file lasts two at most. */
const GENERATION_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** The directory of the person's transformed files below their cache directory. */
const USER_DIRECTORY = join("destack", "transforms");

/** A cache of derived files in a directory, kept by the week of their last use. */
export class DirectoryTransformCache implements TransformCache {
    /** The directory with the generations. */
    readonly #directory: string;
    /** The files, the clock and the randomness the cache uses. */
    readonly #environment: Pick<Environment<"files">, "files" | "clock" | "random">;

    /** Store generations in a directory. */
    constructor(
        directory: string,
        environment: Pick<Environment<"files">, "files" | "clock" | "random">,
    ) {
        this.#directory = directory;
        this.#environment = environment;
    }

    /** Open the person's cache, in their cache directory. */
    static async user(environment: Environment<"files">): Promise<DirectoryTransformCache> {
        const directory = join(await environment.files.cacheDirectory(), USER_DIRECTORY);

        return new DirectoryTransformCache(directory, environment);
    }

    /** Read a key's file and move it to this week's generation, absent on a miss. */
    async read(key: Digest): Promise<Uint8Array<ArrayBuffer> | undefined> {
        // read this week's file
        const { files } = this.#environment;
        const [current, previous] = this.#generations();
        const target = this.#path(current, key);
        const bytes = await files.readFile(target).catch(FileSystemError.absent);
        if (bytes !== undefined) {
            return bytes;
        }

        // move last week's file, which another process may move first
        const source = this.#path(previous, key);
        const used = await files.readFile(source).catch(FileSystemError.absent);
        if (used !== undefined) {
            await files.mkdir(dirname(target), { recursive: true });
            await files.rename(source, target).catch(FileSystemError.absent);
        }

        return used;
    }

    /** Write a key's file in this week's generation. */
    async write(key: Digest, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
        // write the file beside its place, then move it in whole
        const { files, random } = this.#environment;
        const [current] = this.#generations();
        const target = this.#path(current, key);
        const writing = `${target}.${Uuid.v4(random)}`;
        await files.mkdir(dirname(target), { recursive: true });
        await files.writeFile(writing, bytes);
        await files.rename(writing, target);
    }

    /** Remove the generations before last week's. */
    async collect(): Promise<void> {
        // list the generations
        const { files } = this.#environment;
        const kept = new Set(this.#generations());
        const entries = await files.readDirectory(this.#directory).catch(FileSystemError.absent);

        // remove the earlier ones
        for (const { name } of entries ?? []) {
            if (!kept.has(name)) {
                await files.remove(join(this.#directory, name), { recursive: true, force: true });
            }
        }
    }

    /** List this week's generation and last week's, by the weeks since the epoch. */
    #generations(): readonly [string, string] {
        const week = Math.floor(this.#environment.clock.now() / GENERATION_MILLISECONDS);

        return [String(week), String(week - 1)];
    }

    /** Locate a key's file in a generation. */
    #path(generation: string, key: Digest): string {
        return join(this.#directory, generation, key.slice(0, 2), key);
    }
}
