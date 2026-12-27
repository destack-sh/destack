import { GitAuthor } from "@destack/git";
import { resolve } from "node:path";
import { MachineHome } from "@destack/machine/process";
import { LATEST_CHANNEL } from "@destack/object";
import { PackageName } from "@destack/package";
import { present } from "@destack/schema";
import { CommandOption, type CommandBody } from "../command/command.ts";
import { PackageSpecifier } from "../catalog/specifier.ts";
import { CliError } from "../error/index.ts";

/** The template a package is made from unless another is asked for. */
const DEFAULT_TEMPLATE = "@destack/template-blank";

/** Make a package from a published template in a new repository, checked out on this computer. */
export const newCommand: CommandBody = {
    arguments: [
        { name: "package", usage: "@handle/name" },
        { name: "directory", default: "", isDirectory: true },
    ],
    options: {
        template: {
            type: "string",
            description: `The template's package, ${DEFAULT_TEMPLATE} by default`,
            argument: "@scope/name[@version]",
        },
    },
    isJson: true,
    async run({ arguments: { package: named, directory }, options, isJson: json }, context) {
        // read the package's name and the template's release
        const name = PackageName.parse(present(named, "the package argument"));
        const template = PackageSpecifier.release(
            CommandOption.string(options["template"], "template") ?? DEFAULT_TEMPLATE,
        );

        // find the template at its forge
        const { package: found } = await context.published(template.name);
        if (found === undefined) {
            throw CliError.of("PACKAGE_NOT_FOUND", `package '${template.name}' not found`);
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
        const { universe } = session;
        const remote = new URL(`/${name}.git`, universe).href;
        const lease = await forge.client.repository.push({
            spaceId: forge.home,
            id: repository.id,
        });

        // check the repository out under the checkouts directory, else where asked, with the package committed in it
        const target =
            directory === undefined || directory === ""
                ? MachineHome.current(context.environment).checkout(remote)
                : resolve(directory);
        const created = await device.machine().checkout.create({
            machineId: (await device.loopback.read()).machine,
            directory: target,
            source: {
                kind: "template",
                remote,
                template: found.id,
                release: template.release ?? LATEST_CHANNEL,
                name,
                lease,
                author: GitAuthor.of(await session.personal(session.credential.userId)),
            },
        });

        // print the package and the next step
        const { terminal } = context;
        const lines = [
            terminal.event("Created", "done", `package '${name}'`, created.directory),
            terminal.hint("next", `cd ${created.directory} && destack dev`),
        ];
        await context.terminal.print(
            json
                ? JSON.stringify({ name, directory: created.directory, checkout: created.id })
                : lines.join("\n"),
        );
    },
};
