import { join } from "node:path";
import type { FileSystem } from "@destack/environment";
import { BuildError } from "../error/index.ts";

/** Copy a package's files into a new directory, never walking into installed trees. */
export async function copySource(
    origin: string,
    destination: string,
    files: FileSystem,
): Promise<void> {
    // create the directory, then copy each entry but installed trees, walking into directories
    await files.mkdir(destination, { recursive: true });
    const entries = await files.readDirectory(origin);
    for (const entry of entries.filter((each) => each.name !== "node_modules")) {
        const source = join(origin, entry.name);
        const target = join(destination, entry.name);
        if (entry.kind === "directory") {
            await copySource(source, target, files);
        } else if (entry.kind === "symlink") {
            await files.symlink(await files.readLink(source), target);
        } else if (entry.kind === "file") {
            await files.copyFile(source, target);
        } else {
            throw BuildError.of(
                "ASSET_INVALID",
                `package source entry '${source}' is invalid: its kind ${entry.kind} is not supported`,
            );
        }
    }
}
