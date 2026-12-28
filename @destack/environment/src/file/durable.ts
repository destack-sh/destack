import { dirname } from "node:path";
import type { FileSystem } from "./file.ts";

/** The permission bits of a directory that only its owner opens. */
const DIRECTORY_MODE = 0o700;

/** Create a directory and write each new name on its path to the device. */
export async function createDurably(directory: string, files: FileSystem): Promise<void> {
    // find the nearest existing ancestor, then create the directory and its missing parents
    let existing = directory;
    while (!(await files.exists(existing))) {
        existing = dirname(existing);
    }
    if (existing === directory) {
        return;
    }
    await files.mkdir(directory, { recursive: true, mode: DIRECTORY_MODE });

    // sync each new name's directory, from the last one up to the existing ancestor
    for (let current = directory; current !== existing; current = dirname(current)) {
        await files.sync(dirname(current), "device");
    }
}
