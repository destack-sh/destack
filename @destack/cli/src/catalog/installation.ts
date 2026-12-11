import { type InstallationSource, LATEST_CHANNEL, ReleaseSource } from "@destack/object";
import objectPackage from "@destack/object/package";
import { type PackageId, PackageName } from "@destack/package";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { database, type Installation } from "@destack/installation/object";
import { Release } from "@destack/registry/object";
import { RegistryError } from "@destack/registry/error";
import { type Identifier, present, schema } from "@destack/schema";
import installationPackage from "@destack/installation/package";
import { type CommandBody, type CommandCall, CommandOption } from "../command/command.ts";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { InstallationWatch } from "./status.ts";
import { LocalCheckout } from "../checkout/checkout.ts";

/** The separator of a package specifier's version or tag. */
const VERSION_SEPARATOR = "@";

/** A directory argument: one starting with `.` or `/`, such as `.`, `./site` or `/work/site`. */
const DIRECTORY_PATTERN = /^[./]/u;

/** The installation argument of plan, approve and reject. */
const INSTALLATION_ARGUMENT = { name: "installation", usage: "name" } as const;

/** What install reads: a release or channel, or a package directory of a checkout. */
export type PackageSpecifier =
    | {
          /** A package's release by version, or the release a channel points at. */
          readonly kind: "release";
          /** The package's name, such as @ada/tasks. */
          readonly name: string;
          /** The version or channel, latest by default. */
          readonly release: string;
      }
    | {
          /** A package directory of a checkout on this computer. */
          readonly kind: "checkout";
          /** The directory, relative to the working directory or absolute. */
          readonly directory: string;
      };

/** Read package specifiers. */
export const PackageSpecifier = {
    /** Read `@scope/name[@version]` or `./dir`. */
    read(text: string): PackageSpecifier {
        // read a checkout's directory by its path
        if (DIRECTORY_PATTERN.test(text)) {
            return { kind: "checkout", directory: text };
        }

        // read a package's version or channel, latest by default, after its name's leading separator
        const separator = text.lastIndexOf(VERSION_SEPARATOR);
        const name = separator > 0 ? text.slice(0, separator) : text;
        if (!PackageName.safeParse(name).success) {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version]`,
            );
        }

        return {
            kind: "release",
            name,
            release: separator > 0 ? text.slice(separator + 1) : LATEST_CHANNEL,
        };
    },

    /** Read `@scope/name[@version|@channel]`, refusing a checkout. */
    release(text: string): Extract<PackageSpecifier, { readonly kind: "release" }> {
        const specifier = PackageSpecifier.read(text);
        if (specifier.kind !== "release") {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version], not a branch`,
            );
        }

        return specifier;
    },
};

/** The option placing an installation below a parent, home by default, else at the top. */
export const INSTALLATION_PARENT_OPTIONS = {
    parent: {
        type: "string",
        description:
            "The installation it is placed below, home by default; --no-parent places it at the top",
        argument: "name",
        isNegatable: true,
    },
} as const;

/** The parent a command asks for: home for a new installation by default, none, or a named one. */
export type InstallationParentOption =
    | { readonly kind: "default" }
    | { readonly kind: "none" }
    | { readonly kind: "named"; readonly name: string };

/** Parent options read from a command's options. */
export const InstallationParentOption = {
    /** Read the parent the options ask for: a name, none, or the default. */
    read(options: CommandCall["options"]): InstallationParentOption {
        const parent = options["parent"];

        return parent === false
            ? { kind: "none" }
            : typeof parent === "string"
              ? { kind: "named", name: parent }
              : { kind: "default" };
    },
};

/** Trust options read from a command's options. */
export const InstallationTrustOption = {
    /** Read the trust the options ask for, refusing both, else null to keep it. */
    read(options: CommandCall["options"]): Installation["trust"] | null {
        // read each flag
        const isTrusted = options["trusted"] === true;
        const isUntrusted = options["untrusted"] === true;

        // refuse both, else take the one asked for
        if (isTrusted && isUntrusted) {
            throw CliError.of("USAGE_INVALID", "options are invalid: use --trusted or --untrusted");
        }

        return isTrusted ? "trusted" : isUntrusted ? "untrusted" : null;
    },
};

/** Install a package or change its version, and follow it until its space serves it. */
export const installCommand: CommandBody = {
    arguments: [
        {
            name: "package",
            usage: "@scope/name[@version] or ./directory",
        },
    ],
    options: {
        name: {
            type: "string",
            description: "The installation's name in the space, the package's name by default",
            argument: "name",
        },
        ...INSTALLATION_PARENT_OPTIONS,
        trusted: {
            type: "boolean",
            description: "Trust its code with your full access, running it in the host",
        },
        untrusted: {
            type: "boolean",
            description: "Run its code isolated, as a new installation does by default",
        },
        yes: { type: "boolean", description: "Approve each plan the installation waits on" },
    },
    isJson: true,
    async run({ arguments: { package: given }, options, isJson: json }, context) {
        // follow a checkout's or a repository's branch, or a package's release or tag
        const specifier = present(given, "the package argument");
        const named = CommandOption.string(options["name"], "name");
        const read = PackageSpecifier.read(specifier);
        let target: InstallationTarget;
        // push a checkout and install its build
        if (read.kind === "checkout") {
            target = await (
                await LocalCheckout.open(read.directory, false, context)
            ).target(context);
        }
        // follow a release or a tag
        else {
            target = await InstallationTarget.release(read, context);
        }

        // install it, and follow it until its space serves it
        const space = await context.requireSpace();
        const { id, name } = await target.install(
            space,
            named,
            InstallationParentOption.read(options),
            InstallationTrustOption.read(options),
            context,
        );
        await new InstallationWatch(id, space, context).current(options["yes"] === true, json);

        // report what it runs and its version
        await context.terminal.print(
            json
                ? JSON.stringify({ id, name, ...target.output })
                : context.terminal.event(
                      "Installed",
                      "done",
                      `installation '${name}'`,
                      target.detail,
                  ),
        );
    },
};

/** Uninstall a package's installation, or the one of a name, keeping its data unless purged. */
export const uninstallCommand: CommandBody = {
    arguments: [{ name: "installation", usage: "@scope/name|name" }],
    options: {
        yes: { type: "boolean", description: "Uninstall without asking" },
        purge: {
            type: "boolean",
            description: "Delete the package's data in the space too, which cannot be undone",
        },
    },
    isJson: true,
    async run({ arguments: { installation: given }, options, isJson: json }, context) {
        // find the package's one installation in the space, or the one of the name
        const asked = present(given, "the installation argument");
        const space = await context.requireSpace();
        const stack = await context.package(installationPackage, await context.locate());
        const where = PackageName.safeParse(asked).success
            ? { packageId: await packageOf(asked, context) }
            : { name: asked };
        const items = await stack.installation.findMany({ scope: space, where, limit: 1 });
        const [installed] = items;
        if (installed === undefined) {
            throw CliError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${asked}' of '${space}' not found`,
            );
        }

        // ask before deleting its resources, and its data when purged, on a terminal or with --yes
        const { name } = installed;
        const isPurging = options["purge"] === true;
        const deleted = isPurging ? "its resources and its data" : "its resources";
        const question = `Uninstall installation '${name}' and delete ${deleted}?`;
        if (!(await context.isConfirmed(options["yes"] === true, question))) {
            throw CliError.of(
                "COMMAND_BLOCKED",
                isPurging
                    ? `cannot uninstall '${name}': deletes its resources and its data, so confirm it with --yes`
                    : `cannot uninstall '${name}': deletes its resources, so confirm it with --yes`,
            );
        }

        // delete it, follow it until its controller removed it, then drop its package's tables when purged
        await stack.installation.delete({
            scope: space,
            id: installed.id,
        });
        await new InstallationWatch(installed.id, space, context).removed(json);
        if (isPurging) {
            await purge(installed.packageId, context);
        }

        // report it
        await context.terminal.print(
            json
                ? JSON.stringify({ id: installed.id, name, isPurged: isPurging })
                : context.terminal.event(
                      "Uninstalled",
                      "done",
                      `installation '${name}'${isPurging ? " and its data" : ""}`,
                  ),
        );
    },
};

/** Delete the data a space keeps of a package no installation runs, which cannot be undone. */
export const purgeCommand: CommandBody = {
    arguments: [{ name: "package", usage: "@scope/name" }],
    options: { yes: { type: "boolean", description: "Purge without asking" } },
    isJson: true,
    async run({ arguments: { package: given }, options, isJson: json }, context) {
        // ask before deleting the package's data, on a terminal or with --yes
        const asked = present(given, "the package argument");
        const question = `Delete the data of '${asked}'? This cannot be undone.`;
        if (!(await context.isConfirmed(options["yes"] === true, question))) {
            throw CliError.of(
                "COMMAND_BLOCKED",
                `cannot purge '${asked}': cannot be undone, so confirm it with --yes`,
            );
        }

        // drop its tables
        await purge(await packageOf(asked, context), context);
        await context.terminal.print(
            json
                ? JSON.stringify({ package: asked })
                : context.terminal.event("Purged", "done", `the data of '${asked}'`),
        );
    },
};

/** Show an installation, its resources and the plan it waits on. */
export const planCommand: CommandBody = {
    arguments: [INSTALLATION_ARGUMENT],
    isJson: true,
    options: { watch: { type: "boolean", description: "Follow it as it changes" } },
    async run({ arguments: { installation: name }, options, isJson: json }, context) {
        // show it once, or each change when watched
        const space = await context.requireSpace();
        const stack = await context.package(installationPackage, await context.locate());
        const { id } = await stack.installation.get({
            scope: space,
            id: present(name, "the installation argument"),
        });
        const live = context.terminal.live(json);
        for await (const status of new InstallationWatch(id, space, context).statuses()) {
            await live.show(status.show(json, context));
            if (options["watch"] !== true) {
                break;
            }
        }
    },
};

/** Approve the plan an installation waits on. */
export const approveCommand: CommandBody = decideCommand("approve");

/** Reject the plan an installation waits on. */
export const rejectCommand: CommandBody = decideCommand("reject");

/** Decide the plan an installation waits on through its change request, by the reviewed digest. */
function decideCommand(decision: "approve" | "reject"): CommandBody {
    return {
        arguments: [INSTALLATION_ARGUMENT],
        isJson: true,
        options: {
            plan: {
                type: "string",
                description: "The digest of the plan you reviewed",
                argument: "digest",
            },
        },
        async run({ arguments: { installation: name }, options, isJson: json }, context) {
            // require the reviewed plan's digest
            const plan = CommandOption.string(options["plan"], "plan");
            if (plan === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    "usage is invalid: give the reviewed plan's digest with --plan",
                );
            }

            // read the plan the installation waits on, refusing another digest
            const space = await context.requireSpace();
            const location = await context.locate();
            const stack = await context.package(installationPackage, location);
            const { id } = await stack.installation.get({
                scope: space,
                id: present(name, "the installation argument"),
            });
            const waiting = await stack.installation.plan({ scope: space, id });
            if (waiting.digest !== plan || waiting.approval === null) {
                throw CliError.of(
                    "PLAN_BLOCKED",
                    `cannot apply plan '${plan}': missing change request for '${name}'`,
                );
            }

            // decide its change request's approval
            const objects = await context.package(objectPackage, location);
            await objects.approval[decision]({
                scope: space,
                id: waiting.approval,
            });
            const done = decision === "approve" ? "Approved" : "Rejected";
            await context.terminal.print(
                json
                    ? JSON.stringify({ id, plan, decision })
                    : context.terminal.event(done, "done", `plan '${plan}'`),
            );
        },
    };
}

/** Find a package by its name at its forge, refusing a missing one. */
async function packageOf(name: string, context: CommandContext): Promise<PackageId> {
    const { package: found } = await context.published(name);
    if (found === undefined) {
        throw CliError.of("PACKAGE_NOT_FOUND", `package '${name}' not found`);
    }

    return found.id;
}

/** What an installation runs: the package, its source, and what to report. */
export class InstallationTarget {
    /** The installed package. */
    readonly packageId: PackageId;
    /** The version it is installed at by name. */
    readonly source: InstallationSource;
    /** The installation's name unless one is asked for. */
    readonly fallback: string;
    /** What the JSON output reports of it. */
    readonly output: Readonly<Record<string, string | null>>;
    /** What the terminal output says it runs and follows. */
    readonly detail: string;

    /** Take the package, its version and what to report. */
    constructor(
        fields: Pick<InstallationTarget, "packageId" | "source" | "fallback" | "output" | "detail">,
    ) {
        // set the package, its version and what to report
        this.packageId = fields.packageId;
        this.source = fields.source;
        this.fallback = fields.fallback;
        this.output = fields.output;
        this.detail = fields.detail;
    }

    /** Resolve a package's release or channel: a version pins its release, a channel follows it. */
    static async release(
        specifier: Extract<PackageSpecifier, { readonly kind: "release" }>,
        context: CommandContext,
    ): Promise<InstallationTarget> {
        // take the package's name and the version or channel asked for
        const { name: packageName, release: asked } = specifier;
        const source = ReleaseSource.of(asked);

        // find the package's release asked, naming the package the person asked for
        const { client, home, package: found } = await context.published(packageName);
        if (found === undefined) {
            throw CliError.of("PACKAGE_NOT_FOUND", `package '${packageName}' not found`);
        }
        const resolved = await Release.find(client, home, found.id, source).catch(
            (error: unknown) => {
                if (RegistryError.is(error, "RELEASE_NOT_FOUND")) {
                    throw CliError.of(
                        "RELEASE_NOT_FOUND",
                        `release '${asked}' of '${packageName}' not found`,
                        { cause: error },
                    );
                }
                throw error;
            },
        );
        const released = resolved.version;

        // follow a channel, else pin the release
        const followed = source.kind === "channel" ? source.channel : null;
        const updates = followed === null ? "pinned" : `${followed}, updates automatically`;

        return new InstallationTarget({
            packageId: found.id,
            source: followed === null ? { kind: "release", version: released } : source,
            fallback: PackageName.split(packageName).local,
            output: {
                package: packageName,
                version: released,
                follows: followed,
            },
            detail: `${packageName} ${released} · ${updates}`,
        });
    }

    /** Create the package's installation in a space, or change its version and trust. */
    async install(
        space: Identifier<"space">,
        asked: string | undefined,
        parent: InstallationParentOption,
        trust: Installation["trust"] | null,
        context: CommandContext,
    ): Promise<{ readonly id: Identifier<"installation">; readonly name: string }> {
        // read the package's installation, of which a space has one, and the one of that name
        const stacks = await context.package(installationPackage, await context.place(space));
        const find = async (where: { readonly packageId: PackageId } | { readonly name: string }) =>
            (await stacks.installation.findMany({ scope: space, where, limit: 1 }))[0];
        const { packageId, source } = this;

        // set the trust asked for, unless the installation has it
        const entrust = async (row: Pick<Installation, "id" | "trust">) => {
            if (trust !== null && row.trust !== trust) {
                await stacks.installation.trust({ scope: space, id: row.id, trust });
            }
        };
        const installed = await find({ packageId });
        const name = asked ?? installed?.name ?? this.fallback;

        // find the parent asked for, the space's home for a new installation by default
        const parentName =
            parent.kind === "named"
                ? parent.name
                : parent.kind === "default" && installed === undefined
                  ? HOME_INSTALLATION
                  : undefined;
        const found = parentName === undefined ? undefined : await find({ name: parentName });
        if (parentName !== undefined && found === undefined) {
            throw CliError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${parentName}' not found: place '${name}' below an installation of the space`,
            );
        }
        const placed =
            found !== undefined
                ? { parent: { id: found.id } }
                : parent.kind === "none"
                  ? { parent: null }
                  : {};

        // create it, refusing a name another package's installation has
        if (installed === undefined) {
            if ((await find({ name })) !== undefined) {
                throw CliError.of(
                    "INSTALLATION_NAME_EXISTS",
                    `installation '${name}' already exists: it installs another package, so choose another name with --name`,
                );
            }
            const created = await stacks.installation.create({
                scope: space,
                packageId,
                source,
                ...(found === undefined ? {} : { parent: { id: found.id } }),
                name,
            });
            await entrust(created);

            return { id: created.id, name };
        }
        // refuse another name for the package's one installation
        else if (installed.name !== name) {
            throw CliError.of(
                "INSTALLATION_NAME_EXISTS",
                `installation '${installed.name}' already exists: it is the package's one installation in the space, so leave --name out`,
            );
        }
        // change the version it runs
        else {
            const updated = await stacks.installation.update({
                scope: space,
                id: installed.id,
                revision: installed.revision,
                source,
                ...placed,
                kind: "manual",
            });
            await entrust(updated);

            return { id: installed.id, name };
        }
    }
}

/** Drop the tables the space's main database keeps of a package. */
async function purge(packageId: PackageId, context: CommandContext): Promise<void> {
    // open the space's databases as the person, stepping up as the purge asks
    const discovery = await context.discovery();
    const entry = present(discovery.noun(database), "the database noun");
    const noun = await entry.open(context);
    const client = await noun.client(context);

    // find the space's main database
    const listed = await client.run(noun.type, noun.method("list"), {
        where: { name: MAIN_DATABASE },
        limit: 1,
    });
    const [main] = schema
        .looseObject({ items: schema.array(schema.looseObject({ id: schema.string() })) })
        .parse(listed).items;

    // drop the package's tables it keeps
    const target = present(main, `the main database of ${await context.requireSpace()}`);
    await client.run(noun.type, "purge", { id: target.id, packageId });
}
