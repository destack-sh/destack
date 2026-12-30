import { argument, t } from "@destack/locale";
import { GitAuthor } from "@destack/git";
import { resolve } from "node:path";
import { MachineHome } from "@destack/machine/process";
import type { Checkout } from "@destack/machine/checkout";
import { LATEST_CHANNEL } from "@destack/object";
import { PackageName } from "@destack/package";
import { present } from "@destack/schema";
import { Animation } from "../terminal/animation.ts";
import type { CommandContext } from "../command/context.ts";
import { CommandOption, type CommandBody, type CommandOptionValue } from "../command/command.ts";
import { SentenceError } from "../command/failure.ts";
import { PackageSpecifier } from "../catalog/specifier.ts";
import { CliError } from "../error/index.ts";
import { LocalCheckout } from "./checkout.ts";

/** The template a package is made from unless another is asked for. */
const DEFAULT_TEMPLATE = "@destack/template-blank";

/** The sentence while a package is made. */
const MAKING = t`Creating “${argument("name")}”`;

/** The refusal of a name that no package can have. */
const UNNAMED = t`“${argument("name")}” cannot be a name`;

/** Make a package from a published template in a new repository, checked out on this computer. */
export const newCommand: CommandBody = {
    arguments: [
        { name: "package", usage: "name" },
        { name: "directory", default: "", isDirectory: true },
    ],
    options: {
        template: {
            type: "string",
            example: "@destack/template-blank",
        },
    },
    isJson: true,
    async run({ arguments: { package: named, directory }, options, isJson: json }, context) {
        // read the package's name, in the person's own account where it has no handle
        const { terminal } = context;
        const session = await context.session();
        const personal = await session.personal(session.credential.userId);
        const typed = present(named, "the package argument");
        const full = typed.includes("/") ? typed : `@${personal.handle}/${typed}`;
        const { data: name } = PackageName.safeParse(full);
        if (name === undefined) {
            const error = CliError.of(
                "USAGE_INVALID",
                `package '${typed}' is invalid: must be small letters, digits and dashes`,
            );
            const sentence = { ...UNNAMED, values: { name: typed } };
            throw terminal.isTerminal
                ? new SentenceError(
                      sentence,
                      undefined,
                      error,
                      "Use small letters, digits and dashes.",
                  )
                : error;
        }

        // make it, and turn a sentence meanwhile for a person
        const making = () => make(name, directory ?? "", options["template"], context);
        const sentence = { ...MAKING, values: { name } };
        const created = await Animation.during(sentence, json, context, making);

        // print the package and the next step, a folder below the person's own from there
        const { home } = context.environment.host;
        const isBelow = created.directory.startsWith(`${home}/`);
        const shown = isBelow ? `~${created.directory.slice(home.length)}` : created.directory;
        const lines = [
            terminal.line("done", { ...t`“${argument("name")}” created`, values: { name } }, shown),
            terminal.next(`cd ${shown} && destack dev`),
        ];
        await context.terminal.print(
            json
                ? JSON.stringify({ name, directory: created.directory, checkout: created.id })
                : lines.join("\n"),
        );
    },
};

/** Make a package from a template in its account's repository, and check it out. */
async function make(
    name: string,
    directory: string,
    template: CommandOptionValue,
    context: CommandContext,
): Promise<Checkout> {
    // read the template
    const release = PackageSpecifier.release(
        CommandOption.string(template, "template") ?? DEFAULT_TEMPLATE,
    );

    // find the template at its forge
    const { package: found } = await context.published(release.name);
    if (found === undefined) {
        throw CliError.of("PACKAGE_NOT_FOUND", `package '${release.name}' not found`);
    }

    // take the package's repository in its account, else create it, at its universe's address
    const device = await context.device();
    const forge = await context.registry(name);
    const { local } = PackageName.split(name);
    const [listed] = await forge.client.repository.findMany({
        scope: forge.home,
        where: { account: forge.account, name: local },
        limit: 1,
    });
    const repository =
        listed ??
        (await forge.client.repository.create({
            spaceId: forge.home,
            account: forge.account,
            name: local,
            hosting: "platform",
        }));
    const session = await context.session();
    const remote = await LocalCheckout.address(forge.client, forge.home, repository.id, name);
    const lease = await forge.client.repository.push({
        spaceId: forge.home,
        id: repository.id,
    });

    // check the repository out under the checkouts directory, else where asked, with the package committed in it
    const target =
        directory === ""
            ? MachineHome.current(context.environment).checkout(remote)
            : resolve(directory);

    return await device.machine().checkout.create({
        machineId: (await device.loopback.read()).machine,
        directory: target,
        source: {
            kind: "template",
            remote,
            template: found.id,
            release: release.release ?? LATEST_CHANNEL,
            name,
            lease,
            author: GitAuthor.of(await session.personal(session.credential.userId)),
        },
    });
}
