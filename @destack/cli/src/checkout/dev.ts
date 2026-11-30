import { Manager } from "@destack/access";
import { outputsOf } from "@destack/build";
import { readPackageJson } from "@destack/build/local";
import { type PackageJson, PackageName } from "@destack/package";
import { type Identifier, present, schema, type Version } from "@destack/schema";
import * as stackObject from "@destack/stack/object";
import * as checkoutObject from "@destack/machine/checkout";
import { SYNCED } from "@destack/object";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";

import { RequestId } from "@destack/sync";
import { Account } from "@destack/account/object";
import { LocalCheckout } from "./checkout.ts";
import { InstallationStatus } from "../catalog/status.ts";
import stackPackage from "@destack/stack/package";
import type {} from "@destack/package/import-meta";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import {
    INSTALLATION_PARENT_OPTIONS,
    InstallationParentOption,
    InstallationTarget,
    PackageSpecifier,
} from "../catalog/installation.ts";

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

/** The option developing a package in a fork in the person's own account. */
const FORK_OPTION = {
    fork: {
        type: "boolean",
        description: "Develop the package in a fork in your own account",
    },
} as const;

/** Develop a checkout live through this computer. */
export const devCommand: CommandBody = {
    arguments: [
        {
            name: "target",
            default: ".",
            isDirectory: true,
            usage: "./directory | installation | @scope/name",
        },
    ],
    options: { ...INSTALLATION_PARENT_OPTIONS, ...FORK_OPTION },
    isJson: true,
    async run({ arguments: { target: given }, options, isJson: json }, context) {
        // read a path or a package by its specifier, else an installation of the space by its name
        const asked = present(given, "the target argument");
        const specifier = TARGET_PATTERN.test(asked) ? PackageSpecifier.read(asked) : undefined;
        if (specifier?.kind !== "checkout") {
            throw CliError.of(
                "USAGE_INVALID",
                `target '${asked}' is invalid: give a checkout's directory, such as './${asked}'`,
            );
        }

        // open the checkout, and the space's installation of its package
        const isFork = options["fork"] === true;
        const checkout = await LocalCheckout.open(specifier.directory, isFork, context);
        const spaceId = await context.requireSpace();
        const device = await context.device();
        const place = await device.locate(spaceId);
        const stack = await context.package(stackPackage, place);
        const { items } = await stack.installation.list({
            scope: spaceId,
            where: { packageId: checkout.package.id },
            limit: 1,
        });
        const [installed] = items;
        const isDeclared = installed !== undefined && Manager.isManaged(installed);
        const selection = {
            kind: "checkout",
            machine: checkout.machine,
            checkout: checkout.id,
            build: null,
        } as const;
        const request = () => RequestId.create(device.environment);

        // detach a declared installation's selection, then select the checkout
        if (isDeclared) {
            await stack.installation.detach({
                scope: spaceId,
                id: installed.id,
                requestId: request(),
                fields: ["selection"],
            });
        }
        if (installed !== undefined) {
            const current = await stack.installation.get({ scope: spaceId, id: installed.id });
            await stack.installation.update({
                scope: spaceId,
                id: installed.id,
                requestId: request(),
                revision: current.revision,
                selection,
            });
        }
        // install the package following the checkout
        const { id, name } =
            installed ??
            (await new InstallationTarget({
                packageId: checkout.package.id,
                selection,
                fallback: PackageName.split(checkout.package.name).local,
                output: { package: checkout.package.name, directory: checkout.path },
                detail: `${checkout.package.name} from checkout '${checkout.path}'`,
            }).install(undefined, undefined, InstallationParentOption.read(options), context));

        // let this computer develop it as the person
        const login = (await context.signedIn()).row.id;
        const checkouts = device.machine().checkout;
        await checkouts.follow({
            machineId: checkout.machine,
            id: checkout.id,
            requestId: request(),
            space: spaceId,
            installation: id,
            directory: checkout.path,
            login,
        });

        // print where the installation answers, as a development server prints its address
        const { terminal } = context;
        const session = await context.session();
        const url = await device
            .lookup(session)
            .origin(await context.address(spaceId), name, place);
        await terminal.print(
            json
                ? JSON.stringify({
                      id,
                      name,
                      url,
                      package: checkout.package.name,
                      directory: checkout.path,
                  })
                : terminal.event(
                      "Developing",
                      "running",
                      `installation '${name}' ${url}`,
                      `${checkout.package.name} from checkout '${checkout.path}' · live on each save`,
                  ),
        );

        // show the installation at each change until interrupted
        using interrupt = new Interrupt(context.environment.process);
        const live = terminal.live(json);
        const showing = (async () => {
            for await (const status of InstallationStatus.follow(id, context, interrupt.signal)) {
                await live.show(status.show(json, context));
            }
        })();

        // print each failed sync of the checkout once, and its recovery
        await using followed = new AsyncDisposableStack();
        const local = await device.follow({ checkout: checkoutObject.checkout }, followed);
        const found = local.query.checkout.findFirst({ where: { id: checkout.id } });
        const syncing = (async () => {
            let shown: string | undefined;
            for await (const row of found.watch(interrupt.signal)) {
                // skip a row whose failure did not change
                const synced = row?.conditions[SYNCED];
                const failure = synced?.status === "false" ? synced.message : undefined;
                if (failure === shown) {
                    continue;
                }
                shown = failure;

                // print the condition as JSON
                if (json) {
                    await terminal.print(JSON.stringify({ id, synced: synced ?? null }));
                }
                // print a recovery
                else if (failure === undefined) {
                    await terminal.print(
                        terminal.event("Synced", "done", `checkout '${checkout.path}'`),
                    );
                }
                // print a failure
                else {
                    await terminal.print(terminal.event("Failed", "failed", failure));
                }
                live.release();
            }
        })();
        try {
            await Promise.all([showing, syncing]);
        }
        // stop developing, pinning the running build
        finally {
            await checkouts.unfollow({
                machineId: checkout.machine,
                id: checkout.id,
                requestId: request(),
                installation: id,
            });
            if (isDeclared) {
                await stack.installation.attach({
                    scope: spaceId,
                    id,
                    requestId: request(),
                    fields: ["selection"],
                });
            } else {
                const running = await stack.installation.get({ scope: spaceId, id });
                if (running.versionType === "build" && running.versionId !== null) {
                    await stack.installation.update({
                        scope: spaceId,
                        id,
                        requestId: request(),
                        revision: running.revision,
                        selection: {
                            kind: "build",
                            build: schema.identifier("build").parse(running.versionId),
                        },
                    });
                }
            }
        }
        interrupt.require();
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
        yes: { type: "boolean", description: "Allow the space's stack to publish as you" },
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
    const accountId = await context.claimant(PackageName.split(read.package.name).handle);
    const home = Account.home(accountId);
    const built = await build(context, directory, json, values, home, "release");

    // publish the build and the account's builds it pins that the forge lacks, as the person
    const consent = values["yes"] === true ? "approve" : "ask";
    const stack = await context.package(stackPackage, await device.locate(home), consent);
    const published = await stack.build.publish({
        spaceId: built.space,
        id: built.id,
        requestId: RequestId.create(device.environment),
        account: accountId,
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
    const { client, home } = await context.registry(name);
    const { version } = await client.package.next({ spaceId: home, name });

    return version;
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
    const { environment } = device;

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
        requestId: RequestId.create(environment),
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
    for await (const row of builds.query.build
        .findFirst({ where: { id } })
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
