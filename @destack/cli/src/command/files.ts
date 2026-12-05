import { type Environment, FileSystemError, Pipe } from "@destack/environment";
import type { ClientFiles, ClientFileStatus } from "@destack/machine/computer";
import { CliError } from "../error/index.ts";

/** The suffix of a file being saved, renamed away once it is whole. */
const PARTIAL = ".partial";

/** The files of the terminal a command line runs from, read and written here. */
export class LocalClientFiles implements ClientFiles {
    /** The files here. */
    readonly #files: Environment<"files">["files"];

    /** Reach the files here. */
    constructor(files: Environment<"files">["files"]) {
        this.#files = files;
    }

    /** Read a path's status, absent where nothing is. */
    readonly stat = async (path: string): Promise<ClientFileStatus | undefined> => {
        // read it, taking a missing path as none
        const status = await this.#files.stat(path).catch((error: unknown) => {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        });

        return status === undefined
            ? undefined
            : { isFile: status.kind === "file", size: status.size };
    };

    /** Read a file's bytes from a start to an end, refusing a file that became shorter. */
    readonly read = async (
        path: string,
        start: number,
        end: number,
    ): Promise<Uint8Array<ArrayBuffer>> => {
        // read until the range is whole
        await using file = await this.#files.open(path, { read: true });
        await file.seek(start);
        const bytes = new Uint8Array(end - start);
        for (let read = 0; read < bytes.byteLength;) {
            const count = await file.read(bytes.subarray(read));
            if (count === null) {
                throw CliError.of("USAGE_INVALID", `file '${path}' is invalid: became shorter`);
            }
            read += count;
        }

        return bytes;
    };

    /** Save bytes at a path once whole, refusing to replace a file where the path must be new. */
    readonly save = async (
        path: string,
        body: ReadableStream<Uint8Array>,
        isNew: boolean,
    ): Promise<void> => {
        // refuse to replace a file that another person's name picked
        if (isNew && (await this.#files.exists(path))) {
            await body.cancel();
            throw CliError.of(
                "USAGE_INVALID",
                `file '${path}' is invalid: exists already, so give another --output`,
            );
        }

        // write it beside its place, and put it there once it is whole
        const partial = `${path}${PARTIAL}`;
        try {
            await using file = await this.#files.open(partial, { write: true, createNew: true });
            await Pipe.to(body, file.writable());
        }
        // stop the bytes and remove the partial file once writing fails
        catch (error) {
            await body.cancel(error);
            await this.#files.remove(partial, { force: true });
            throw error;
        }
        await this.#files.rename(partial, path);
    };
}
