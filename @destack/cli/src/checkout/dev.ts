import { Animation } from "../terminal/animation.ts";
import { INDENT, MARGIN } from "../terminal/terminal.ts";
import { argument, type Message, t } from "@destack/locale";
import { outputsOf } from "@destack/build";
import { readPackageJson } from "@destack/build/local";
import { MachineError } from "@destack/machine/error";
import { type PackageJson, PackageName, PackageRole } from "@destack/package";
import { TestPlan } from "@destack/test/plan";
import { type Identifier, present, Version } from "@destack/schema";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import * as stackObject from "@destack/installation/object";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";

import { SpaceAddress } from "@destack/account/address";
import * as accountObject from "@destack/account/object";
import { LocalCheckout } from "./checkout.ts";
import installationPackage from "@destack/installation/package";
import { installation } from "@destack/installation/object";
import { ObjectWatch } from "../catalog/status.ts";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { PackageSpecifier } from "../catalog/specifier.ts";
import { Release } from "@destack/registry/object";

/** The sentence of a build. */
const BUILT = t`“${argument("name")}” built`;

/** The option selecting the outputs a build builds. */
const OUTPUTS_OPTION = {
    outputs: {
        type: "string",
        example: "browser,server",
    },
} as const;

/** The start of a target that is a path or a package, such as `./tasks` or `@ada/tasks`. */
const TARGET_PATTERN = /^[./@]/u;

/** The version a build takes: a development build's, or a release's. */
type BuildVersion =
    | { readonly kind: "development" }
    | { readonly kind: "release"; readonly version: Version };

/** Select a checkout in this computer's sandbox for the computer to develop live. */
export const devCommand: CommandBody = {
    commands: {
        list: {
            description: "List running checkouts",
            load: async () => devListCommand,
        },
        stop: {
            description: "Stop a running checkout",
            load: async () => devStopCommand,
        },
    },
    arguments: [
        {
            name: "target",
            default: ".",
            isDirectory: true,
            usage: "./directory | @scope/name",
        },
    ],
    options: {
        fork: {
            type: "boolean",
            description: "Work in a fork",
        },
        debounce: {
            type: "string",
            description: "Delay in milliseconds",
            example: "200",
        },
    },
    isJson: true,
    async run({ arguments: { target: given }, options, isJson: json }, context) {
        // read a checkout's directory
        const asked = present(given, "the target argument");
        const specifier = TARGET_PATTERN.test(asked) ? PackageSpecifier.read(asked) : undefined;
        if (specifier?.kind !== "checkout") {
            throw CliError.of(
                "USAGE_INVALID",
                `target '${asked}' is invalid: give a checkout's directory, such as './${asked}'`,
            );
        }

        // link the engine's packages
        const { Project } = await context.module(() => import("@destack/check/project"));
        const project = await Project.open(
            specifier.directory,
            context.environment,
            await context.toolchain(),
        );
        await project.link();

        // serve library packages directly through the computer's warm scenario server
        const directory = await context.environment.files.realPath(specifier.directory);
        const manifest = await readPackageJson(directory, await context.engine());
        const device = await context.device();
        const { terminal } = context;
        if (!PackageRole.isInstallable(manifest.definition.role)) {
            const warm = await device.loopback.openScenarios({ directory });
            await terminal.print(
                json
                    ? JSON.stringify(warm)
                    : terminal.line("running", developing(manifest.package.name), warm.previewUrl),
            );

            return;
        }

        // open the checkout, this computer's sandbox, and the sandbox's installation of its package
        const isFork = options["fork"] === true;
        const checkout = await LocalCheckout.open(specifier.directory, isFork, context);
        const spaceId = await LocalCheckout.sandbox(context);
        const place = await context.place(spaceId);
        const stack = await context.package(installationPackage, place);
        const [installed] = await stack.installation.findMany({
            scope: spaceId,
            where: { packageId: checkout.package.id },
            limit: 1,
        });

        // set how long the checkout's saves stay quiet before a sync
        const debounce = CommandOption.string(options["debounce"], "debounce");
        if (debounce !== undefined) {
            const milliseconds = Number(debounce);
            if (!Number.isInteger(milliseconds) || milliseconds < 0) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `debounce '${debounce}' is invalid: give whole milliseconds, such as 200`,
                );
            }
            await device.machine().checkout.update({
                machineId: checkout.machine,
                id: checkout.id,
                debounce: milliseconds,
            });
        }

        // point the installation at the checkout, else install one
        const source = {
            kind: "checkout",
            machine: checkout.machine,
            checkout: checkout.id,
        } as const;
        if (installed !== undefined) {
            // select the checkout
            const current = await stack.installation.get({ scope: spaceId, id: installed.id });
            await stack.installation.update({
                scope: spaceId,
                id: installed.id,
                revision: current.revision,
                source,
            });
        }
        const { id, name } =
            installed ??
            (await stack.installation.create({
                scope: spaceId,
                packageId: checkout.package.id,
                source,
                name: PackageName.split(checkout.package.name).local,
                trust: "trusted",
            }));

        // open the app's warm scenario preview when the package declares browser scenarios
        const planned = await TestPlan.of(
            directory,
            context.environment.files,
            TestPlan.view({ isOpen: false, isMatrix: false, observe: [] }),
        );
        const hasBrowserScenarios = planned.targets.some(
            (target) => target.tier === "scenario" && target.kind === "browser",
        );
        const warm = hasBrowserScenarios
            ? await device.loopback.openScenarios({ directory }).catch((error: unknown) => {
                  if (MachineError.is(error, "MACHINE_UNAVAILABLE")) {
                      return undefined;
                  }
                  throw error;
              })
            : undefined;

        // read the installation's address
        const session = await context.session();
        const universe = await session.credential.issuer.universe();
        const address = await context.spaceAddress(spaceId);
        const url = universe.installation({ ...SpaceAddress.origin(address), name }, place.url);

        // tell a program what starts, and a person once it runs
        const started = json
            ? JSON.stringify({
                  id,
                  space: spaceId,
                  name,
                  url,
                  ...(warm === undefined ? {} : { scenarios: warm.previewUrl }),
                  checkout: checkout.id,
                  machine: checkout.machine,
                  package: checkout.package.name,
                  directory: checkout.path,
              })
            : terminal.line("running", developing(checkout.package.name), url);
        if (json || !terminal.isTerminal) {
            await terminal.print(started);
        }

        // wait until it runs
        const installations = await context.replica({ space: spaceId }, { type: installation });
        await new ObjectWatch(installation, installations, id, context).settle(false, json);
        if (!json) {
            const ready = { ...t`“${argument("name")}” is ready`, values: { name } };
            const scenarios = warm === undefined ? [] : [`Scenarios at ${warm.previewUrl}`];
            const lines = [
                terminal.line("done", ready, url),
                ...scenarios.map((line) => (terminal.isTerminal ? `${INDENT}${line}` : line)),
            ];
            await terminal.print(lines.join("\n"));
        }
    },
};

/** List active warm scenario checkouts on this computer. */
const devListCommand: CommandBody = {
    isJson: true,
    async run({ isJson: json }, context) {
        // read the active warm scenario entries from the local machine
        const device = await context.device();
        const entries = await device.loopback.listScenarios();
        const { terminal } = context;
        if (json) {
            await terminal.print(JSON.stringify({ entries }));

            return;
        }
        if (entries.length === 0) {
            await terminal.print(`${terminal.isTerminal ? INDENT : ""}No running checkouts`);

            return;
        }
        const lines = entries.map(
            (entry) => `${entry.installation}  ${entry.previewUrl}  ${entry.directory}`,
        );
        await terminal.print(lines.join("\n"));
    },
};

/** Stop a warm checkout's scenario server on this computer. */
const devStopCommand: CommandBody = {
    arguments: [{ name: "target", isDirectory: true, usage: "./directory" }],
    options: {
        all: { type: "boolean", description: "Stop every checkout" },
    },
    isJson: true,
    async run({ arguments: { target }, options, isJson: json }, context) {
        // stop the named directory, or all when --all or no target is given
        const device = await context.device();
        const directory = options["all"] === true ? undefined : target;
        const stopped = await device.loopback.stopScenarios(directory);
        const { terminal } = context;
        await terminal.print(
            json
                ? JSON.stringify({ stopped })
                : stopped.length === 0
                  ? `${terminal.isTerminal ? INDENT : ""}No running checkouts`
                  : terminal.line(
                        "done",
                        `${stopped.length} ${stopped.length === 1 ? "checkout" : "checkouts"} stopped`,
                    ),
        );
    },
};

/** Build a checkout's package in the space, following its phases. */
export const buildCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    isJson: true,
    options: OUTPUTS_OPTION,
    async run({ arguments: { package: directory }, options, isJson: json }, context) {
        const built = await build(
            context,
            present(directory, "the package argument"),
            json,
            options,
            await context.requireSpace(),
            { kind: "development" },
        );
        await context.terminal.print(
            json
                ? JSON.stringify(built)
                : context.terminal.line("done", { ...BUILT, values: { name: built.package.name } }),
        );
    },
};

/** Build a checkout's package in the space and publish the build to the registry. */
export const publishCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    isJson: true,
    options: {
        ...OUTPUTS_OPTION,
        yes: { type: "boolean", description: "Skip questions" },
        dirty: {
            type: "boolean",
            description: "Include uncommitted changes",
        },
        channel: {
            type: "string",
            example: "latest",
        },
    },
    async run({ arguments: { package: directory }, options, isJson: json }, context) {
        await publish(context, present(directory, "the package argument"), json, options);
    },
};

/** Build a checkout's package in its account's home and publish it with its dependencies. */
async function publish(
    context: CommandContext,
    directory: string,
    json: boolean,
    values: CommandCall["options"],
): Promise<void> {
    // build the package in its account's home
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        await context.engine(),
    );
    const account = await context.claimant(PackageName.split(read.package.name).handle);
    const home = accountObject.Account.home(account.id);

    // build the package once at its next release version
    const { client, home: forge, package: found } = await context.published(read.package.name);
    const newest = await Release.newest(client, forge, found?.id);
    const now = context.environment.clock.now();
    const next = Version.parse(Version.after(newest?.version, now));
    const built = await build(context, directory, json, values, home, {
        kind: "release",
        version: next,
    });

    // publish the build and the pinned builds the forge lacks
    const approved = values["yes"] === true ? [accountObject.account.permission("publish")] : [];
    const stack = await context.package(installationPackage, await context.place(home), approved);
    const channel = values["channel"];
    const published = await stack.build.publish({
        spaceId: built.space,
        id: built.id,
        account,
        ...(typeof channel === "string" ? { channel } : {}),
    });

    // report unchanged when the build matched the newest unyanked release
    if (published.releases.length === 0 && newest !== undefined) {
        await context.terminal.print(
            json
                ? JSON.stringify(published)
                : context.terminal.line(
                      "done",
                      {
                          ...t`“${argument("name")}” has no changes to publish`,
                          values: { name: read.package.name },
                      },
                      newest.version,
                  ),
        );

        return;
    }

    // print each release, its dependencies before it
    const lines = published.releases.map((release) =>
        context.terminal.line(
            "done",
            { ...t`“${argument("name")}” published`, values: { name: release.package.name } },
            release.package.version,
        ),
    );
    await context.terminal.print(json ? JSON.stringify(published) : lines.join("\n"));
}

/** Build the checkout containing a directory in a space. */
async function build(
    context: CommandContext,
    directory: string,
    json: boolean,
    values: CommandCall["options"],
    space: Identifier<"space">,
    version: BuildVersion,
): Promise<{
    readonly space: string;
    readonly id: Identifier<"build">;
    readonly image: string;
    readonly package: PackageJson["package"];
}> {
    // push the checkout's working tree, or its HEAD for a release unless --dirty is passed
    const checkout = await LocalCheckout.open(directory, false, context);
    const source = version.kind === "release" && values["dirty"] !== true ? "head" : "tree";
    const commit = await checkout.push(context, source);

    // read the space and the outputs
    const stack = await context.package(installationPackage, await context.place(space));
    const named = CommandOption.string(values["outputs"], "outputs");

    // TODO #Robustness: read the package.json of the pushed commit
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        await context.engine(),
    );
    const implied = outputsOf(read);
    const outputs = named?.split(",") ?? Object.keys(implied);

    // create the build of the pushed commit
    const created = await stack.build.create({
        spaceId: space,
        source: {
            kind: "commit",
            repository: checkout.repository,
            commit,
            directory: checkout.path,
        },
        outputs,
        runner: principal.machine.reference(Scope.universe.id, checkout.machine),
        ...(version.kind === "release" ? { version: version.version } : {}),
    });

    // follow it until it finishes, skipping the replica when a cached build already finished
    const finished = stackObject.Build.isFinished(created)
        ? stackObject.Build.of(created)
        : await follow(context, space, created.id, json);

    return {
        space,
        id: created.id,
        image: stackObject.Build.image(finished),
        package: read.package,
    };
}

/** Show each state of a space's build until it finishes. */
async function follow(
    context: CommandContext,
    space: Identifier<"space">,
    id: Identifier<"build">,
    json: boolean,
): Promise<stackObject.Build> {
    // follow the space's build until an interrupt
    const stack = await context.replica({ space }, { build: stackObject.build });
    using interrupt = new Interrupt(context.environment.process);

    // draw it moving for a person until it finishes
    const { terminal } = context;
    const { isTerminal } = terminal;
    const live = terminal.live(json);
    await using animation = new Animation(live, context.environment.clock, (ticks) => ({
        text: `${MARGIN}${terminal.mark("running", ticks)}${MARGIN}Building the app`,
        isMoving: true,
    }));
    if (isTerminal && !json) {
        animation.show();
    }

    // tell a program each phase
    try {
        for await (const row of stack.build
            .findFirst({ scope: space, where: { id } })
            .watch(interrupt.signal)) {
            // show each state, and end once the build finished
            if (row !== undefined) {
                const current = stackObject.Build.of(row);
                if (json || !isTerminal) {
                    await live.show(json ? JSON.stringify(current) : render(current));
                }
                if (stackObject.Build.isFinished(current)) {
                    await animation.clear();

                    return current;
                }
            }
        }
    } catch (error) {
        // end at the interrupt
        if (error !== interrupt.signal.reason) {
            throw error;
        }
    }

    // end as interrupted, else refuse a lost build
    interrupt.require();
    throw CliError.of(
        "FOLLOW_UNAVAILABLE",
        `build '${id}' is unavailable: following stopped before it finished`,
    );
}

/** Render a build's progress, or how it finished. */
function render(current: stackObject.Build): string {
    // show a running build
    if (current.state === "running") {
        return "Building";
    }
    // show how a finished build ended
    else {
        return `Build ${current.state}`;
    }
}

/** Say that a package's changes show as they are saved. */
function developing(name: string): Message {
    return { ...t`Developing “${argument("name")}”`, values: { name } };
}
