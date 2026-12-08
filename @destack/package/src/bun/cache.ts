import { join } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { type Digest, Uuid } from "@destack/schema";
import type { TransformCache } from "../build/build.ts";

/** A build's cache of derived files in a directory, each a file under its key, written whole. */
export class DirectoryTransformCache implements TransformCache {
    /** The directory with the entries. */
    readonly #directory: string;
    /** The files and the randomness the writes use. */
    readonly #environment: Pick<Environment<"files">, "files" | "random">;

    /** Store entries in a directory. */
    constructor(directory: string, environment: Pick<Environment<"files">, "files" | "random">) {
        this.#directory = directory;
        this.#environment = environment;
    }

    /** Read the bytes kept under a key, absent on a miss. */
    readonly read = async (key: Digest): Promise<Uint8Array<ArrayBuffer> | undefined> => {
        try {
            return await this.#environment.files.readFile(this.#path(key));
        } catch (error) {
            // miss a key nothing stored
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        }
    };

    /** Keep bytes under a key for later builds. */
    readonly write = async (key: Digest, bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
        // write the entry beside its place, then move it in whole
        const { files, random } = this.#environment;
        const target = this.#path(key);
        const writing = `${target}.${Uuid.v4(random)}`;
        await files.mkdir(join(this.#directory, key.slice(0, 2)), { recursive: true });
        await files.writeFile(writing, bytes);
        await files.rename(writing, target);
    };

    /** Read the path of a key's file. */
    #path(key: Digest): string {
        return join(this.#directory, key.slice(0, 2), key);
    }
}
