import { CompilerPool } from "@destack/build";
import { LocalBuildStore } from "@destack/build/store";
import type { CheckResult } from "@destack/check/diagnostic";
import type { TestMode } from "@destack/check/project";
import { MachineError } from "@destack/machine/error";
import { Loopback, MachineHome } from "@destack/machine/process";
import { Bookmark } from "@destack/object/client";
import { UpdateError } from "@destack/update";
import { TEST_TIERS, TestCode, type TestTier } from "@destack/test/config";
import { PackageName } from "@destack/package";
import { DirectoryTransformCache } from "@destack/package/bun";
import { present } from "@destack/schema";
import { ScenarioSpace } from "@destack/view/scenario";
import { launchBrowser, ScenarioOrigin } from "@destack/view/scenario/origin";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Animation } from "../terminal/animation.ts";
import { type CommandBody, CommandOption } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";

/** Check a checkout's package: formatting, types, README listings, lints and its own check. */
export const checkCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    options: {
        since: {
            type: "string",
            description: "Start commit",
            example: "main",
        },
    },
    isJson: true,
    async run({ arguments: { package: directory }, options, isJson: json }, context) {
        // check the package with the toolchain it pins
        const project = await context.project(present(directory, "the package argument"));
        const since = typeof options["since"] === "string" ? options["since"] : undefined;
        const checked = await Animation.during("Checking the package", json, context, () =>
            project.check(since === undefined ? {} : { since }),
        );

        // print every diagnostic, refusing a package with any
        await report(checked, "No problems found", json, context);
    },
};

/** Fix a checkout's package: its generated settings, formatting, lints and its own fix. */
export const fixCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    isJson: true,
    async run({ arguments: { package: directory }, isJson: json }, context) {
        // fix the package with the toolchain it pins
        const project = await context.project(present(directory, "the package argument"));

        const fixed = await Animation.during("Fixing the package", json, context, () =>
            project.fix(),
        );

        // print what is left to fix by hand, refusing a package with any
        await report(fixed, "Package fixed", json, context);
    },
};

/** Run a checkout's package's tests, its files' names deriving their tiers and environments. */
export const testCommand: CommandBody = {
    commands: {
        trace: {
            description: "Summarize telemetry",
            load: async (context) =>
                (await context.module(() => import("./trace.ts"))).traceCommand,
        },
    },
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    rest: { name: "files", usage: "file" },
    options: {
        tier: {
            type: "string",
            example: "unit,scenario",
        },
        database: {
            type: "string",
            example: "sqlite",
        },
        grep: {
            type: "string",
            description: "Test name",
            example: '"send mail"',
        },
        list: { type: "boolean", description: "List tests" },
        watch: { type: "boolean", description: "Follow changes" },
        open: {
            type: "boolean",
            description: "Keep the pages open",
        },
        observe: {
            type: "string",
            description: "Observations",
            example: "screenshot.png",
        },
        matrix: {
            type: "strings",
            description: "Variants",
            example: "theme.appearance=light,dark",
        },
        update: {
            type: "boolean",
            description: "Update snapshots",
        },
        profile: {
            type: "boolean",
            description: "Save CPU profiles",
        },
        universe: {
            type: "string",
            example: "https://destack.app",
        },
        as: {
            type: "string",
            description: "Account",
            example: "you@example.com",
        },
        mail: {
            type: "string",
            description: "Sign-in mail",
            example: "mail.log",
        },
        cold: {
            type: "boolean",
            description: "Start a new browser",
        },
    },
    async run({ arguments: { package: directory }, rest, options }, context) {
        // run the package's tests with the toolchain it pins, as the options select
        const project = await context.project(present(directory, "the package argument"));
        const tiers = testTiers(options["tier"]);
        const mode = testMode(options);
        const space = testSpace({ ...options, space: context.spaceOption }, project.manifest.name);
        const grep = typeof options["grep"] === "string" ? options["grep"] : undefined;
        const matrix = CommandOption.strings(options["matrix"], "matrix");

        // run the package's tests, playing plain browser scenarios directly without Vitest
        const isDirectBrowser =
            mode === "run" &&
            space.space === undefined &&
            options["observe"] === undefined &&
            matrix.length === 0 &&
            options["profile"] !== true &&
            options["update"] !== true;
        const code = await project.test({
            ...tiers,
            ...testDatabase(options["database"]),
            files: rest,
            mode,
            isUpdating: options["update"] === true,
            ...(grep === undefined ? {} : { grep }),
            ...(typeof options["observe"] === "string"
                ? { observe: options["observe"].split(",") }
                : {}),
            matrix,
            isProfiling: options["profile"] === true,
            ...space,
            ...(isDirectBrowser
                ? {
                      browser: (scenarios) =>
                          runDirectBrowserScenarios({
                              directory: project.directory,
                              scenarios,
                              isCold: options["cold"] === true,
                              ...(grep === undefined ? {} : { grep }),
                              context,
                          }),
                  }
                : {}),
        });

        // collect the person's builds and transformed modules, now that every test closed them
        const { environment } = context;
        await LocalBuildStore.collect(await LocalBuildStore.userRoot(environment), environment);
        await (await DirectoryTransformCache.user(environment)).collect();

        // refuse a pattern without a test, and a run with failures
        if (code === TestCode.unmatched && grep !== undefined) {
            throw CliError.of("TEST_INVALID", `test is invalid: no test ran for '${grep}'`);
        } else if (code !== TestCode.passed) {
            throw CliError.of("TEST_INVALID", `test is invalid: the run exited with ${code}`);
        }
    },
};

/** Play browser scenarios from the package's own code, in a running machine's browser if any. */
async function runDirectBrowserScenarios(options: {
    readonly directory: string;
    readonly scenarios: readonly string[] | undefined;
    readonly isCold: boolean;
    readonly grep?: string;
    readonly context: CommandContext;
}): Promise<number> {
    // reuse the browser of a running machine
    const { context, scenarios } = options;
    const isCi = context.environment.process.variables["CI"] === "1";
    let endpoint: string | undefined;
    const owned = new AsyncDisposableStack();
    if (!options.isCold && !isCi) {
        try {
            const loopback = new Loopback(
                MachineHome.current(context.environment).directory,
                context.environment,
                new Bookmark(),
            );
            ({ endpoint } = await loopback.browser());
        } catch (error) {
            if (
                !MachineError.is(error, "MACHINE_UNAVAILABLE") &&
                !UpdateError.is(error, "PROFILE_INVALID")
            ) {
                throw error;
            }
        }
    }

    // build the scenarios, then play them
    try {
        // build them with this checkout's engine, which a running machine may not have
        const store = owned.use(
            await LocalBuildStore.open(
                await LocalBuildStore.userRoot(context.environment),
                context.environment,
            ),
        );
        const compilers = owned.use(await CompilerPool.open(store, () => context.toolchain()));
        const { origin } = owned.use(
            await Animation.during("Building the scenarios", false, context, () =>
                ScenarioOrigin.open({
                    root: options.directory,
                    store,
                    compilers,
                    environment: context.environment,
                    isEager: true,
                    ...(scenarios === undefined ? {} : { scenarios }),
                }),
            ),
        );

        // open a browser when no machine runs one
        if (endpoint === undefined) {
            const browser = await launchBrowser();
            owned.defer(async () => browser.close());
            endpoint = browser.wsEndpoint();
        }

        // play the compiled scenarios directly in Bun without Vitest
        const toolchain = await context.toolchain();
        const view = createRequire(
            join(toolchain.locate(["@destack/view"], import.meta.dirname), "package.json"),
        );
        const preload = view.resolve("@destack/package/bun/preload");
        const runner = view.resolve("@destack/view/test/run");
        const { process } = context.environment;
        const child = process.spawn(
            [
                process.executable,
                `--preload=${preload}`,
                "--conditions=development",
                runner,
                origin,
                endpoint,
                ...(options.grep === undefined ? [] : [options.grep]),
            ],
            {
                workingDirectory: options.directory,
                variables: {
                    ...process.variables,
                    DESTACK_VERSION: import.meta.destack.package.version,
                },
                stdout: "inherit",
                stderr: "inherit",
            },
        );

        return await child.exited;
    } finally {
        await owned.disposeAsync();
    }
}

/** Read the space a test run plays its view scenarios in, none for a memory space. */
function testSpace(
    options: Readonly<Record<string, unknown>>,
    name: string | undefined,
): { readonly space?: string } {
    // play in a memory space without a universe
    if (options["universe"] === undefined) {
        return {};
    }

    // refuse a universe without the space, the person and their mail
    const missing = ["space", "as", "mail"].filter((flag) => options[flag] === undefined);
    if (missing.length > 0) {
        const flags = missing.map((flag) => `--${flag}`).join("', '");
        throw CliError.of("TEST_INVALID", `test is invalid: --universe needs '${flags}'`);
    }

    // name the space, the person, their mail and the package's installation
    const parsed = ScenarioSpace.safeParse({
        universe: options["universe"],
        space: options["space"],
        installation: PackageName.split(present(name, "the package's name")).local,
        email: options["as"],
        mail: options["mail"],
    });
    if (!parsed.success) {
        throw CliError.of("TEST_INVALID", `test is invalid: ${parsed.error.message}`);
    }

    return { space: JSON.stringify(parsed.data) };
}

/** Read the tiers a test run selects, refusing an unknown tier. */
function testTiers(value: unknown): { readonly tiers?: readonly TestTier[] } {
    // select the default tiers without the option
    if (typeof value !== "string") {
        return {};
    }

    // read each named tier
    const tiers = value.split(",").map((each) => each.trim());
    const unknown = tiers.find((each) => !(each in TEST_TIERS));
    if (unknown !== undefined) {
        throw CliError.of(
            "USAGE_INVALID",
            `tier '${unknown}' is invalid: use unit, scenario or bench`,
        );
    }

    return { tiers: tiers.filter((each): each is TestTier => each in TEST_TIERS) };
}

/** Read the one database a test run selects, refusing an unknown database. */
function testDatabase(value: unknown): { readonly database?: "sqlite" | "postgresql" } {
    // run every planned database without the option
    if (typeof value !== "string") {
        return {};
    } else if (value !== "sqlite" && value !== "postgresql") {
        throw CliError.of(
            "USAGE_INVALID",
            `database '${value}' is invalid: use sqlite or postgresql`,
        );
    }

    return { database: value };
}

/** Read the one mode the flags select, refusing more than one. */
function testMode(options: Readonly<Record<string, unknown>>): TestMode {
    // take each mode flag given
    const modes = (["list", "watch", "open"] as const).filter((mode) => options[mode] === true);

    // refuse two modes, else take the given one or a plain run
    if (modes.length > 1) {
        const flags = modes.map((mode) => `--${mode}`).join("', '");
        throw CliError.of("USAGE_INVALID", `test is invalid: '${flags}' exclude each other`);
    }

    return modes[0] ?? "run";
}

/** Print a check's or fix's diagnostics, then refuse a package that has any. */
async function report(
    checked: CheckResult,
    sentence: string,
    json: boolean,
    context: CommandContext,
): Promise<void> {
    // print the diagnostics as JSON, or one line each
    const { diagnostics } = checked;
    const lines = diagnostics.map((each) => {
        const [label] = each.labels;
        const place = label === undefined ? "" : `:${label.span.line}:${label.span.column}`;

        return `${each.filename}${place}  ${each.code ?? each.severity}  ${each.message}`;
    });
    const { terminal } = context;
    const clean = terminal.line("done", sentence);
    await terminal.print(
        json ? JSON.stringify(checked) : diagnostics.length === 0 ? clean : lines.join("\n"),
    );

    // refuse a package with diagnostics
    if (diagnostics.length > 0) {
        throw CliError.of(
            "CHECK_INVALID",
            `check is invalid: the package has ${diagnostics.length} diagnostics`,
        );
    }
}
