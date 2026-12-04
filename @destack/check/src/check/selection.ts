import { join } from "node:path";
import { readSourceLayout } from "./sources.ts";
import type { CheckOptions } from "./check.ts";

/** The files at a package's root beside its sources: its manifests and its README. */
const ROOT_FILES = ["package.json", "destack.json", "README.md"];

/** Select a call's files, else the package's source folders, root modules and root files. */
export async function selectFiles(
    options: Pick<CheckOptions, "directory" | "files" | "environment">,
): Promise<string[]> {
    // take the call's selection, else every top-level source the package has
    if (options.files !== undefined) {
        return options.files;
    }
    const roots = await readSourceLayout(options.directory, options.environment.files);

    // add the root files the package has, which the formatter formats as it formats the sources
    const { files } = options.environment;
    const present = [];
    for (const file of ROOT_FILES) {
        if (await files.exists(join(options.directory, file))) {
            present.push(file);
        }
    }

    return [...roots.folders, ...roots.modules, ...present];
}
