import type { Environment } from "@destack/environment";
import { checkPackage, fixPackage } from "./check.ts";
import { formatPackage } from "./format.ts";
import { configurePackage } from "./configuration.ts";
import { CheckError } from "../error/index.ts";
import { listChangedModules, Workspace } from "../workspace/index.ts";
import { Schedule, TestStore } from "../project/index.ts";
import { Toolchain } from "../toolchain/index.ts";
import { Readme } from "../markdown/index.ts";
import { Digest } from "@destack/schema";

/** Run the shared package commands in an environment. */
export async function main(environment: Environment<"files" | "process" | "host">): Promise<void> {
    // read the command and its source selection
    const { process } = environment;
    let [command = "check", ...files] = process.arguments;

    // retain the conventional read-only formatter flag
    if (command === "format" && files.includes("--check")) {
        command = "format-check";
        files = files.filter((file) => file !== "--check");
    }

    // lint the package's modules changed since a base, none when none changed
    const since = command === "check" && files[0] === "--since" ? files[1] : undefined;
    if (since !== undefined) {
        files = await listChangedModules(process.workingDirectory, since, environment);
        if (files.length === 0) {
            await process.stdout.write(`${JSON.stringify({ diagnostics: [] }, null, 4)}\n`);

            return;
        }
    }

    // reject independent tool settings
    if (files.some((file) => file.startsWith("-"))) {
        throw CheckError.of(
            "CONFIGURATION_INVALID",
            "check argument is invalid: tool overrides are not supported",
        );
    }

    // write direct-tool settings when requested
    const options = {
        directory: process.workingDirectory,
        toolchain: Toolchain.workspace(),
        environment,
        ...(files.length ? { files } : {}),
    };
    if (command === "configure") {
        await configurePackage(options.directory, options.toolchain, environment.files);
        return;
    }

    // print the CI runners for packages: their checks and test files
    if (command === "schedule") {
        const workspace = await Workspace.read(options.directory, environment.files);
        if (workspace === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `command 'schedule' is invalid: '${options.directory}' is outside a workspace`,
            );
        }
        const store = await TestStore.open(environment);
        const schedule = await Schedule.of(workspace.root, files, store, environment);
        await process.stdout.write(`${JSON.stringify(schedule.runners)}\n`);

        return;
    }

    // restore or save a package's build outputs by their key
    if (command === "cache") {
        const [verb, name, key, file] = files;
        if (verb === undefined || name === undefined || key === undefined || file === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                "command 'cache' is invalid: needs restore or save, a package, a key and a file",
            );
        }
        const store = await TestStore.open(environment);
        const digest = Digest.parse(key);
        // restore them, printing hit or miss
        if (verb === "restore") {
            const isRestored = await store.restore(name, digest, file);
            await process.stdout.write(isRestored ? "hit\n" : "miss\n");
        }
        // save them
        else if (verb === "save") {
            await store.save(name, digest, file);
        }
        // refuse any other verb
        else {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `command 'cache' is invalid: '${verb}' must be restore or save`,
            );
        }

        return;
    }

    // select the operation without exposing rule overrides
    let result;
    // lint
    if (command === "check") {
        result = await checkPackage(options);
    }
    // fix lints
    else if (command === "fix") {
        result = await fixPackage(options);
    }
    // format, or check the formatting
    else if (command === "format" || command === "format-check") {
        result = await formatPackage(options, command === "format");
    }
    // resolve the README's names first, then compile its listings
    else if (command === "readme") {
        const named = await Readme.resolve(options.directory, environment);
        result =
            named.length > 0
                ? { diagnostics: named }
                : await Readme.check(options.directory, options.toolchain, environment);
    }
    // refuse any other command
    else {
        throw CheckError.of(
            "CONFIGURATION_INVALID",
            `command '${command}' is invalid: must be check, fix, format, format-check, configure, readme, schedule or cache`,
        );
    }

    // report diagnostics or formatter output and preserve failure status
    if ("diagnostics" in result) {
        await process.stdout.write(`${JSON.stringify(result, null, 4)}\n`);
        process.exitCode = result.diagnostics.length > 0 ? 1 : 0;
    } else {
        await process.stdout.write(result.stdout);
        await process.stderr.write(result.stderr);
        process.exitCode = result.code;
    }
}
