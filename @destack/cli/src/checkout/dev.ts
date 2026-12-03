import { outputsOf } from "@destack/build";
import { readPackageJson } from "@destack/build/local";
import { type PackageJson, PackageName } from "@destack/package";
import { type Identifier, present, schema, Version } from "@destack/schema";
import { Address } from "@destack/object";
import * as stackObject from "@destack/stack/object";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";

import { Account } from "@destack/account/object";
import { LocalCheckout } from "./checkout.ts";
import stackPackage from "@destack/stack/package";
import type {} from "@destack/package/import-meta";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { InstallationTarget, PackageSpecifier } from "../catalog/installation.ts";
import { Release } from "@destack/registry/object";

/** The option selecting the outputs a build builds. */
const OUTPUTS_OPTION = {
    outputs: {
        type: "string",
        description:
            "The outputs to build, comma separated, every output the package implies by default",
        argument: "names",
    },
} as const;

/** The start of a target that is a path or a package, such as `./tasks` or `@ada/tasks`. */
const TARGET_PATTERN = /^[./@]/u;

/** The options of `dev`: develop in a fork or in an installation, and wait for quiet saves. */
const DEV_OPTIONS = {
    installation: {
        type: "string",
        description:
            "Develop in this installation instead of your sandbox's, such as @ada/team/tasks",
        argument: "address",
    },
    fork: {
        type: "boolean",
        description: "Develop the package in a fork in your own account",
    },
    debounce: {
        type: "string",
        description: "How long saves stay quiet before a sync, in milliseconds",
        argument: "milliseconds",
    },
} as const;

/** Select a checkout in this computer's sandbox, which the computer then develops live. */
export const devCommand: CommandBody = {
    arguments: [
        {
            name: "target",
            default: ".",
            isDirectory: true,
            usage: "./directory | @scope/name",
        },
    ],
    options: DEV_OPTIONS,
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

        // open the checkout, then the installation asked for, else the sandbox's of its package
        const isFork = options["fork"] === true;
        const checkout = await LocalCheckout.open(specifier.directory, isFork, context);
        const addressed = options["installation"];
        const { spaceId, installationId } =
            typeof addressed === "string"
                ? await installationOf(addressed, context)
                : { spaceId: await LocalCheckout.sandbox(context), installationId: undefined };
        const device = await context.device();
        const place = await device.locate(spaceId);
        const stack = await context.package(stackPackage, place);
        const [installed] = await stack.installation.findMany({
            scope: spaceId,
            where:
                installationId === undefined
                    ? { packageId: checkout.package.id }
                    : { id: installationId },
            limit: 1,
        });

        // refuse an installation of another package
        if (installed !== undefined && installed.packageId !== checkout.package.id) {
            throw CliError.of(
                "USAGE_INVALID",
                `installation '${String(addressed)}' is invalid: runs another package than the checkout's`,
            );
        }
        const { terminal } = context;

        // set how long the checkout's saves stay quiet before a sync
        const debounce = options["debounce"];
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

        // point the installation at the checkout, else install one in the sandbox following it
        const selection = {
            kind: "checkout",
            machine: checkout.machine,
            checkout: checkout.id,
        } as const;
        if (installed !== undefined) {
            // take the selection from a declaration managing it, then select the checkout
            if (installed.managerInstallationId !== null) {
                await stack.installation.detach({
                    scope: spaceId,
                    id: installed.id,
                    fields: ["selection"],
                });
            }
            const current = await stack.installation.get({ scope: spaceId, id: installed.id });
            await stack.installation.update({
                scope: spaceId,
                id: installed.id,
                revision: current.revision,
                selection,
            });
        }
        const { id, name } =
            installed ??
            (await new InstallationTarget({
                packageId: checkout.package.id,
                selection,
                fallback: PackageName.split(checkout.package.name).local,
                output: { package: checkout.package.name, directory: checkout.path },
                detail: `${checkout.package.name} from checkout '${checkout.path}'`,
            }).install(spaceId, undefined, undefined, { kind: "none" }, context));

        // print where the installation answers, as a development server prints its address
        const where = typeof addressed === "string" ? `'${addressed}'` : "this computer's sandbox";
        const session = await context.session();
        const url = await device
            .lookup(session)
            .origin(await context.address(spaceId), name, place);
        await terminal.print(
            json
                ? JSON.stringify({
                      id,
                      space: spaceId,
                      name,
                      url,
                      checkout: checkout.id,
                      machine: checkout.machine,
                      package: checkout.package.name,
                      directory: checkout.path,
                  })
                : terminal.event(
                      "Developing",
                      "running",
                      `installation '${name}' ${url}`,
                      `${checkout.package.name} from checkout '${checkout.path}' · live on each save, in ${where}`,
                  ),
        );
    },
};

/** Read the space and installation an address locates. */
async function installationOf(
    text: string,
    context: CommandContext,
): Promise<{
    readonly spaceId: Identifier<"space">;
    readonly installationId: Identifier<"installation">;
}> {
    // resolve the address within the current space
    const address = Address.safeParse(text);
    if (!address.success) {
        throw CliError.of(
            "USAGE_INVALID",
            `installation '${text}' is invalid: give its address, such as @ada/team/tasks`,
        );
    }
    const lookup = await context.lookup();
    const { object } = await lookup.resolve(address.data, await context.space());

    // refuse anything but an installation of the checkout's package
    if (
        object.packageId !== stackObject.installation.typeReference.packageId ||
        object.type !== stackObject.installation.name
    ) {
        throw CliError.of("USAGE_INVALID", `'${text}' is invalid: must address an installation`);
    }

    return {
        spaceId: schema.identifier("space").parse(object.scope),
        installationId: schema.identifier("installation").parse(object.id),
    };
}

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
        );
        await context.terminal.print(
            json
                ? JSON.stringify(built)
                : context.terminal.event("Built", "done", `build '${built.image}'`),
        );
    },
};

/** Build a checkout's package in the space and publish the build to the registry. */
export const publishCommand: CommandBody = {
    arguments: [{ name: "package", default: ".", isDirectory: true }],
    isJson: true,
    options: {
        ...OUTPUTS_OPTION,
        yes: { type: "boolean", description: "Allow the space's stack to publish as you" },
        channel: {
            type: "string",
            description: "Move this channel to the releases, latest by default",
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
    // build the package in the home of its name's account, whose forge holds its repository and releases
    const device = await context.device();
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        context.environment.files,
    );
    const account = await context.claimant(PackageName.split(read.package.name).handle);
    const home = Account.home(account.id);
    const built = await build(context, directory, json, values, home, "release");

    // publish the build and the account's builds it pins that the forge lacks, as the person
    const consent = values["yes"] === true ? "approve" : "ask";
    const stack = await context.package(stackPackage, await device.locate(home), consent);
    const channel = values["channel"];
    const published = await stack.build.publish({
        spaceId: built.space,
        id: built.id,
        account,
        ...(typeof channel === "string" ? { channel } : {}),
    });

    // print each release, its dependencies before it
    const lines = published.releases.map((release) =>
        context.terminal.event(
            "Published",
            "done",
            `release '${release.package.name}@${release.package.version}'`,
        ),
    );
    await context.terminal.print(json ? JSON.stringify(published) : lines.join("\n"));
}

/** Ask the forge of a package name's account for the version its next release takes. */
async function nextRelease(context: CommandContext, name: string): Promise<Version> {
    const { client, home, package: found } = await context.published(name);
    const next = await Release.next(client, home, found?.id, context.environment.clock.now());

    return Version.parse(next);
}

/** Build the checkout containing a directory in a space. */
async function build(
    context: CommandContext,
    directory: string,
    json: boolean,
    values: CommandCall["options"],
    space: Identifier<"space">,
    version: "development" | "release" = "development",
): Promise<{
    readonly space: string;
    readonly id: Identifier<"build">;
    readonly image: string;
    readonly package: PackageJson["package"];
}> {
    // draw request identifiers from the device's environment
    const device = await context.device();

    // push the checkout's working tree, or its HEAD for a release, which refuses uncommitted changes
    const checkout = await LocalCheckout.open(directory, false, context);
    const { commit } = await checkout.push(context, version === "release" ? "head" : "tree");

    // read the space and the outputs
    const stack = await context.package(stackPackage, await device.locate(space));
    const named = CommandOption.string(values["outputs"], "outputs");
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        context.environment.files,
    );
    const implied = outputsOf(read);
    const outputs = named?.split(",") ?? Object.keys(implied);

    // create the build of the pushed commit, which the space's runner compiles
    const created = await stack.build.create({
        spaceId: space,
        source: {
            kind: "commit",
            repository: checkout.repository,
            commit,
            directory: checkout.path,
        },
        outputs,
        ...(version === "release"
            ? { version: await nextRelease(context, read.package.name) }
            : {}),
    });

    // follow it until it finishes
    const finished = await follow(context, space, created.id, json);

    return {
        space,
        id: created.id,
        image: stackObject.Build.image(finished),
        package: read.package,
    };
}

/** Show each state of a space's build until it finishes, leaving it running on an interrupt. */
async function follow(
    context: CommandContext,
    space: Identifier<"space">,
    id: Identifier<"build">,
    json: boolean,
): Promise<stackObject.Build> {
    // copy the space's builds until an interrupt, which leaves the build running for whoever shares it
    const client = await context.device();
    const session = await context.session();
    await using opened = new AsyncDisposableStack();
    const builds = await client.open(session, { space }, { build: stackObject.build }, opened);
    using interrupt = new Interrupt(context.environment.process);

    // show each phase until the build finishes
    const live = context.terminal.live(json);
    for await (const row of builds.build.findFirst({ where: { id } }).watch(interrupt.signal)) {
        // show each state, and end once the build finished
        if (row !== undefined) {
            const current = stackObject.Build.of(row);
            await live.show(json ? JSON.stringify(current) : render(current));
            if (stackObject.Build.isFinished(current)) {
                return current;
            }
        }
    }

    // end as interrupted, else refuse a build followed no longer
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
