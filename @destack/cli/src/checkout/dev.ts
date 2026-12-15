import { outputsOf } from "@destack/build";
import { readPackageJson } from "@destack/build/local";
import { type PackageJson, PackageName } from "@destack/package";
import { type Identifier, present, Version } from "@destack/schema";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import * as stackObject from "@destack/installation/object";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";

import { SpaceAddress } from "@destack/account/address";
import { Account } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { LocalCheckout } from "./checkout.ts";
import installationPackage from "@destack/installation/package";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { InstallationTarget, PackageSpecifier } from "../catalog/installation.ts";
import { Release, release } from "@destack/registry/object";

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
    options: {
        fork: {
            type: "boolean",
            description: "Develop the package in a fork in your own account",
        },
        debounce: {
            type: "string",
            description: "How long saves stay quiet before a sync, in milliseconds",
            argument: "milliseconds",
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

        // link the engine's packages, which a fresh clone lacks
        const { Project } = await context.module(() => import("@destack/check/project"));
        const project = await Project.open(specifier.directory, context.environment);
        await project.link();

        // open the checkout, this computer's sandbox, and the sandbox's installation of its package
        const isFork = options["fork"] === true;
        const checkout = await LocalCheckout.open(specifier.directory, isFork, context);
        const spaceId = await LocalCheckout.sandbox(context);
        const device = await context.device();
        const place = await context.place(spaceId);
        const stack = await context.package(installationPackage, place);
        const [installed] = await stack.installation.findMany({
            scope: spaceId,
            where: { packageId: checkout.package.id },
            limit: 1,
        });
        const { terminal } = context;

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

        // point the installation at the checkout, else install one in the sandbox following it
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
            (await new InstallationTarget({
                packageId: checkout.package.id,
                source,
                fallback: PackageName.split(checkout.package.name).local,
                output: { package: checkout.package.name, directory: checkout.path },
                detail: `${checkout.package.name} from checkout '${checkout.path}'`,
            }).install(spaceId, undefined, { kind: "none" }, context));

        // print where the installation answers, as a development server prints its address
        const session = await context.session();
        const universe = await session.credential.issuer.universe();
        const address = await context.spaceAddress(spaceId);
        const url = universe.installation({ ...SpaceAddress.origin(address), name }, place.url);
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
                      `${checkout.package.name} from checkout '${checkout.path}' · live on each save, in this computer's sandbox`,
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
        yes: { type: "boolean", description: "Allow the account's home to publish as you" },
        dirty: {
            type: "boolean",
            description: "Build and publish the uncommitted working tree instead of HEAD",
        },
        channel: {
            type: "string",
            description: "Move this channel to the releases, latest by default",
        },
        notarize: {
            type: "boolean",
            description: "Notarize the releases in the universe, which mounts them in Home",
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
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        await context.engine(),
    );
    const account = await context.claimant(PackageName.split(read.package.name).handle);
    const home = Account.home(account.id);

    // build the package in the home
    const built = await build(context, directory, json, values, home, "release");

    // publish the build and the account's builds it pins that the forge lacks, as the person
    const consent = values["yes"] === true ? "approve" : "ask";
    const stack = await context.package(installationPackage, await context.place(home), consent);
    const channel = values["channel"];
    const published = await stack.build.publish({
        spaceId: built.space,
        id: built.id,
        account,
        ...(typeof channel === "string" ? { channel } : {}),
    });

    // notarize each release in the universe, refused unless the person may notarize
    if (values["notarize"] === true) {
        const { client } = await context.registry(read.package.name);
        const notarizations = (await context.session()).client(accountPackage).notarization;
        for (const each of published.releases) {
            const [row] = await client.release.findMany({
                scope: home,
                where: { parent: { id: each.package.id }, version: each.package.version },
                limit: 1,
            });
            const found = present(row, `release '${each.package.name}@${each.package.version}'`);
            await notarizations.create({ release: release.reference(home, found.id) });
        }
    }

    // print each release, its dependencies before it
    const lines = published.releases.map((each) =>
        context.terminal.event(
            "Published",
            "done",
            `release '${each.package.name}@${each.package.version}'`,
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
    // push the checkout's working tree, or its HEAD for a release unless --dirty is passed
    const checkout = await LocalCheckout.open(directory, false, context);
    const source = version === "release" && values["dirty"] !== true ? "head" : "tree";
    const commit = await checkout.push(context, source);

    // read the space and the outputs
    const stack = await context.package(installationPackage, await context.place(space));
    const named = CommandOption.string(values["outputs"], "outputs");

    // TODO #Robustness: read the package.json of the pushed commit, which a release builds
    const read = await readPackageJson(
        await context.environment.files.realPath(directory),
        await context.engine(),
    );
    const implied = outputsOf(read);
    const outputs = named?.split(",") ?? Object.keys(implied);

    // create the build of the pushed commit, which the computer holding the checkout compiles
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
    // stream the space's build until an interrupt, which leaves the build running for whoever shares it
    const stack = await context.connection(installationPackage, await context.place(space));
    using interrupt = new Interrupt(context.environment.process);

    // show each phase until the build finishes
    const live = context.terminal.live(json);
    try {
        for await (const row of stack.build
            .findFirst({ scope: space, where: { id } })
            .watch(interrupt.signal)) {
            // show each state, and end once the build finished
            if (row !== undefined) {
                const current = stackObject.Build.of(row);
                await live.show(json ? JSON.stringify(current) : render(current));
                if (stackObject.Build.isFinished(current)) {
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
