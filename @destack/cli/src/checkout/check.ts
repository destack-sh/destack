import { CompilerPool, LocalBuildStore } from "@destack/build";
import type { CheckResult } from "@destack/check/diagnostic";
import type { TestMode } from "@destack/check/project";
import { MachineError } from "@destack/machine/error";
import { Loopback, MachineHome } from "@destack/machine/process";
import { Bookmark } from "@destack/object/client";
import { UpdateError } from "@destack/update";
import { TEST_TIERS, type TestTier } from "@destack/test/config";
import { PackageName } from "@destack/package";
import { Toolchain } from "@destack/package/toolchain";
import { present } from "@destack/schema";
import { ScenarioSpace } from "@destack/view/scenario";
import { launchBrowser, ScenarioOrigin } from "@destack/view/scenario/origin";
import { createRequire } from "node:module";
import { type CommandBody, CommandOption } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";

/** Check a checkout's package: formatting, types, README listings, lints and its own check. */
export const checkCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    options: {
        since: {
            type: "string",
            description: "Lint only the modules changed since a commit",
            argument: "commit",
        },
    },
    isJson: true,
    async run({ arguments: { package: directory }, options, isJson: json }, context) {
        // check the package with the toolchain it pins
        const project = await context.project(present(directory, "the package argument"));
        const since = typeof options["since"] === "string" ? options["since"] : undefined;
        const checked = await project.check(since === undefined ? {} : { since });

        // print every diagnostic, refusing a package with any
        await report(checked, "Checked", json, context);
    },
};

/** Fix a checkout's package: its generated settings, formatting, lints and its own fix. */
export const fixCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    isJson: true,
    async run({ arguments: { package: directory }, isJson: json }, context) {
        // fix the package with the toolchain it pins
        const project = await context.project(present(directory, "the package argument"));

        // print what is left to fix by hand, refusing a package with any
        await report(await project.fix(), "Fixed", json, context);
    },
};

/** Run a checkout's package's tests, its files' names deriving their tiers and environments. */
export const testCommand: CommandBody = {
    commands: {
        trace: {
            description:
                "Summarize a test run's telemetry: statements and passes by owner, against a baseline",
            load: async (context) =>
                (await context.module(() => import("./trace.ts"))).traceCommand,
        },
    },
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    rest: { name: "files", usage: "file" },
    options: {
        tier: {
            type: "string",
            description: "The tiers to run, comma separated: unit, scenario, bench",
            argument: "tiers",
        },
        database: {
            type: "string",
            description: "The one database to run against: sqlite or postgresql",
            argument: "database",
        },
        grep: {
            type: "string",
            description: "Run the tests whose full name matches the pattern",
            argument: "pattern",
        },
        list: { type: "boolean", description: "List the tests instead of running them" },
        watch: { type: "boolean", description: "Run the tests again on each change" },
        open: {
            type: "boolean",
            description:
                "Keep the run up, playing again on each change, and print where its pages answer",
        },
        observe: {
            type: "string",
            description:
                "Read observations after each step, by file name, comma separated: markup.html, screenshot.png, focused",
            argument: "observations",
        },
        matrix: {
            type: "strings",
            description:
                "Play each scenario across a global's values, every combination a cell: theme.name=destack,enceladus",
            argument: "axis",
        },
        update: {
            type: "boolean",
            description: "Write the snapshots the tests compare against anew",
        },
        profile: {
            type: "boolean",
            description:
                "Save CPU profiles of each scenario's start and steps beside its observations",
        },
        universe: {
            type: "string",
            description:
                "Play the view scenarios in a universe by its origin, in the space of --space, signed in by --as with a code from --mail",
            argument: "origin",
        },
        as: {
            type: "string",
            description: "The email of the person a universe's scenarios sign in as",
            argument: "email",
        },
        mail: {
            type: "string",
            description:
                "The file a local universe keeps its printed mail in, for the sign-in code",
            argument: "file",
        },
        cold: {
            type: "boolean",
            description:
                "Run isolated without reusing a running Destack machine's warm browser or scenario server",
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

        // collect the person's build store once a day, now that every test closed it
        const { environment } = context;
        await LocalBuildStore.collect(await LocalBuildStore.userRoot(environment), environment);

        // refuse a run with failures
        if (code !== 0) {
            throw CliError.of("TEST_INVALID", `test is invalid: the run exited with ${code}`);
        }
    },
};

/** Play browser scenarios directly without Vitest, reusing a warm daemon when available. */
async function runDirectBrowserScenarios(options: {
    readonly directory: string;
    readonly scenarios: readonly string[] | undefined;
    readonly isCold: boolean;
    readonly grep?: string;
    readonly context: CommandContext;
}): Promise<number> {
    // reuse a running local machine's warm browser and scenario origin when available
    const { context, scenarios } = options;
    const isCi = context.environment.process.variables["CI"] === "1";
    let origin: string | undefined;
    let endpoint: string | undefined;
    const owned = new AsyncDisposableStack();
    if (!options.isCold && !isCi) {
        try {
            const loopback = new Loopback(
                MachineHome.current(context.environment).directory,
                context.environment,
                new Bookmark(),
            );
            const [browser, served] = await Promise.all([
                loopback.browser(),
                loopback.openScenarios({
                    directory: options.directory,
                    ...(scenarios === undefined ? {} : { scenarios }),
                    isRebuild: true,
                }),
            ]);
            origin = served.origin;
            endpoint = browser.endpoint;
        } catch (error) {
            if (
                !MachineError.is(error, "MACHINE_UNAVAILABLE") &&
                !UpdateError.is(error, "PROFILE_INVALID")
            ) {
                throw error;
            }
        }
    }

    // open an in-process scenario origin and headless browser when no warm daemon answered
    try {
        if (origin === undefined || endpoint === undefined) {
            const store = owned.use(
                await LocalBuildStore.open(
                    await LocalBuildStore.userRoot(context.environment),
                    context.environment,
                ),
            );
            const compilers = owned.use(
                await CompilerPool.open(store, async () => Toolchain.workspace()),
            );
            const served = owned.use(
                await ScenarioOrigin.open({
                    root: options.directory,
                    store,
                    compilers,
                    environment: context.environment,
                    isOpen: true,
                    ...(scenarios === undefined ? {} : { scenarios }),
                }),
            );
            const browser = await launchBrowser();
            owned.defer(async () => browser.close());
            origin = served.origin;
            endpoint = browser.wsEndpoint();
        }

        // play the compiled scenarios directly in Bun without Vitest
        const require = createRequire(import.meta.url);
        const preload = require.resolve("@destack/package/bun/preload");
        const runner = require.resolve("@destack/view/test/run");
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
    verb: "Checked" | "Fixed",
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
    const clean = terminal.event(verb, "done", "no diagnostics");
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
