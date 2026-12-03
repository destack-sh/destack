import { Profile } from "@destack/update/release";
import { Link } from "@destack/desktop/link";
import { window } from "@destack/desktop/object";
import { present } from "@destack/schema";
import { CommandOption, type CommandBody } from "../command/command.ts";

import type { CommandContext } from "../command/context.ts";
import { Application } from "@destack/desktop/workload";
import { CliError } from "../error/index.ts";
import { SpaceAddress } from "@destack/account/address";
import { Address } from "@destack/object";
import { VIEW_PARAMETER } from "@destack/view/declare";

/** Open a link or an address in a desktop window or the browser. */
export const openCommand: CommandBody = {
    arguments: [{ name: "target", usage: "link|address" }],
    isJson: true,
    options: {
        view: {
            type: "string",
            description: "The view to open, the strongest presenting the object by default",
            argument: "name",
        },
        browser: { type: "boolean", description: "Open in the browser" },
    },
    async run({ arguments: { target: given }, options, isJson: json }, context) {
        // read the link of this profile's desktop, else an address
        const target = present(given, "the target argument");
        const links = Link.of(Profile.current(context.environment));
        const view = CommandOption.string(options["view"], "view");
        const linked = links.parse(target);
        const address = linked ?? (await addressOf(target, view, context));

        // open its page on its origin in the browser, which signs the person in at the universe
        if (options["browser"] === true) {
            const session = await context.session();
            const device = await context.device();
            const { url } = await device.launch(session, address);
            await context.terminal.printDiagnostic(
                context.terminal.event("Opening", "running", url),
            );
            await context.environment.opener.openUrl(url);
            await context.terminal.print(
                json ? JSON.stringify({ url }) : context.terminal.event("Opened", "done", url),
            );
        }
        // open it as a window of the running desktop, else launch the desktop with it
        else {
            const link = links.format(address);
            const desktop = new Application((await context.device()).home, context.environment);
            if (await desktop.isRunning()) {
                await using stack = new AsyncDisposableStack();
                const windows = await context.objects({ window }, stack);
                await windows.window.open({ link });
            } else {
                await desktop.launch(desktop.locate(), link);
            }
            await context.terminal.print(
                json ? JSON.stringify({ link }) : context.terminal.event("Opened", "done", link),
            );
        }
    },
};

/** Read an address, absolute within the space for a relative one, in the view asked for. */
async function addressOf(
    target: string,
    view: string | undefined,
    context: CommandContext,
): Promise<Address> {
    // refuse text that is no address
    const parsed = Address.safeParse(target);
    if (!parsed.success) {
        throw CliError.of(
            "USAGE_INVALID",
            `'${target}' is invalid: must be a link or an address, such as @handle/space/TRK-214`,
        );
    }

    // read a relative address within the space, then ask for the view
    const { account, path, state } = Address.parts(parsed.data);
    const asked = { ...state, ...(view === undefined ? {} : { [VIEW_PARAMETER]: view }) };
    if (account !== undefined) {
        return Address.of({ account, path, state: asked });
    }
    const { handle, space } = SpaceAddress.origin(
        await context.address(await context.requireSpace()),
    );

    return Address.of({ account: handle, path: [space, ...path], state: asked });
}
