import type { FileSystem } from "@destack/environment";
import { join, resolve } from "node:path";
import { formatConfiguration, formatSource } from "@destack/package/toolchain";
import { checkPackageDirectory } from "../toolchain/index.ts";
import { checkConfiguration } from "./configuration.ts";
import type { CheckOptions } from "./index.ts";
import { runTool, type ToolResult } from "./tool.ts";
import { selectFiles } from "./selection.ts";

export { formatSource };

/** The files kept as written: migration snapshots, generated JSON Schemas, byte-exact fixtures. */
const WRITTEN_AS_IS = [
    "**/migration/**/snapshot.json",
    "**/schemas/*.json",
    "**/fixture/**/source/**",
    "**/fixture/**/expected/**",
] as const;

/** The longest the formatter runs, in milliseconds, far above formatting a scope's sources. */
const FORMAT_TIMEOUT = 30_000;

/** Format package source, or check its formatting without writing. */
export async function formatPackage(options: CheckOptions, write = true): Promise<ToolResult> {
    // verify editor settings before preparing the managed invocation
    const { files } = options.environment;
    const engine = await options.toolchain.engine(files);
    await checkConfiguration(options.directory, engine, options.plugins);

    // find the formatter among the tools
    const executable = join(
        options.toolchain.locate(["oxfmt"], checkPackageDirectory()),
        "bin",
        "oxfmt",
    );

    // isolate the generated format configuration
    const temporary = await files.makeTemporaryDirectory("destack-format-");
    try {
        // supply fixed formatting and include every selected file
        const configuration = join(temporary, "format.json");
        await files.writeTextFile(configuration, JSON.stringify(formatConfiguration));
        // leave the files kept as written
        const ignore = await writeIgnore(temporary, files);

        return await runTool(
            executable,
            [
                "--config",
                configuration,
                "--disable-nested-config",
                "--ignore-path",
                ignore,
                write ? "--write" : "--list-different",
                "--",
                ...(await selectFiles(options)).map((file) => resolve(options.directory, file)),
            ],
            resolve(options.directory),
            options.environment,
            {
                signal: AbortSignal.any([
                    options.environment.clock.timeout(FORMAT_TIMEOUT),
                    ...(options.signal === undefined ? [] : [options.signal]),
                ]),
            },
        );
    } finally {
        await files.remove(temporary, { recursive: true });
    }
}

/** Write the ignore file of the files kept as written into a directory, answering its path. */
export async function writeIgnore(directory: string, files: FileSystem): Promise<string> {
    const ignore = join(directory, "ignore");
    await files.writeTextFile(ignore, WRITTEN_AS_IS.map((pattern) => `${pattern}\n`).join(""));

    return ignore;
}
