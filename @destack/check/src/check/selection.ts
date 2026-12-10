import { join, relative, resolve } from "node:path";
import type { FileSystem } from "@destack/environment";
import { OUTPUT_DIRECTORIES, readSourceLayout } from "./sources.ts";
import type { CheckOptions } from "./check.ts";
import { Workspace } from "../workspace/workspace.ts";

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
    const { files } = options.environment;
    const roots = await readSourceLayout(options.directory, files);

    // split the folders around the workspace members nested in them, which check themselves
    const workspace = await Workspace.read(options.directory, files);
    const nested =
        workspace === undefined
            ? []
            : workspace
                  .nested(options.directory)
                  .map((member) => relative(options.directory, resolve(workspace.root, member)));
    const folders: string[] = [];
    for (const folder of roots.folders) {
        folders.push(...(await around(options.directory, folder, nested, files)));
    }

    // add the root files the package has, which the formatter formats as it formats the sources
    const present = [];
    for (const file of ROOT_FILES) {
        if (await files.exists(join(options.directory, file))) {
            present.push(file);
        }
    }

    return [...folders, ...roots.modules, ...present];
}

/** Select a folder, else its entries around the nested members below it. */
async function around(
    directory: string,
    folder: string,
    nested: readonly string[],
    files: FileSystem,
): Promise<string[]> {
    // leave out a member
    if (nested.includes(folder)) {
        return [];
    }
    // keep a folder without members below it whole
    else if (!nested.some((member) => member.startsWith(`${folder}/`))) {
        return [folder];
    }

    // split the folder into its visible entries
    const entries: string[] = [];
    for (const { name, kind } of await files.readDirectory(join(directory, folder))) {
        const path = join(folder, name);
        const isHidden = name.startsWith(".") || OUTPUT_DIRECTORIES.includes(name);
        // split a folder in turn
        if (kind === "directory" && !isHidden) {
            entries.push(...(await around(directory, path, nested, files)));
        }
        // keep a file
        else if (kind === "file") {
            entries.push(path);
        }
    }

    return entries.toSorted();
}
