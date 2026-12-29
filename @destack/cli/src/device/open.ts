import { Profile } from "@destack/update/release";
import { Link } from "@destack/desktop/link";
import { window } from "@destack/desktop/object";
import { Failure } from "@destack/error";
import { argument, t } from "@destack/locale";
import { present } from "@destack/schema";
import { SentenceError } from "../command/failure.ts";
import { CommandOption, type CommandBody } from "../command/command.ts";

import type { CommandContext } from "../command/context.ts";
import { Application } from "@destack/desktop/workload";
import { CliError } from "../error/index.ts";
import { SpaceAddress } from "@destack/account/address";
import { Address, Flag } from "@destack/object";

/** The refusal to open a window where no desktop is installed. */
const UNOPENED = t`Could not open “${argument("target")}”`;

/** Open a link or an address, else the space, in a desktop window or the browser. */
export const openCommand: CommandBody = {
    arguments: [{ name: "target", default: "", usage: "link|address" }],
    isJson: true,
    options: {
        view: {
            type: "string",
            example: "about",
        },
        browser: { type: "boolean", description: "Use the browser" },
    },
    async run({ arguments: { target: given }, options, isJson: json }, context) {
        // take the space without a target
        const target =
            given === ""
                ? await context.spaceAddress(await context.requireSpace())
                : present(given, "the target argument");

        // read the link of this profile's desktop, else an address
        const links = Link.of(Profile.current(context.environment));
        const view = CommandOption.string(options["view"], "view");
        const linked = links.parse(target);
        const address = linked ?? (await addressOf(target, view, context));

        // open its page on its origin in the browser, which signs the person in at the universe
        if (options["browser"] === true) {
            const session = await context.session();
            const device = await context.device();
            const { url } = await device.url(session, address, context.consent());

            // show the address without the access token in its query
            const { origin, pathname } = new URL(url);
            const shown = `${origin}${pathname}`;
            await context.terminal.printDiagnostic(
                context.terminal.line("running", "Opening your browser", shown),
            );
            await context.environment.opener.openUrl(url);
            await context.terminal.print(
                json
                    ? JSON.stringify({ url: shown })
                    : context.terminal.line("done", "Browser opened", shown),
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
                await desktop.launch(locate(desktop, target, context), link);
            }
            await context.terminal.print(
                json
                    ? JSON.stringify({ link })
                    : context.terminal.line("done", "Window opened", link),
            );
        }
    },
};

/** Locate the desktop application, telling a person without it how to use the browser. */
function locate(desktop: Application, target: string, context: CommandContext): string {
    try {
        return desktop.locate();
    } catch (error) {
        // keep any other failure, and the code for a program
        const isMissing = Failure.find(error)?.reason === "APPLICATION_BLOCKED";
        if (!isMissing || !context.terminal.isTerminal) {
            throw error;
        }

        throw new SentenceError(
            { ...UNOPENED, values: { target } },
            `destack open ${Flag.quote(target)} --browser`,
            error,
            "This computer does not have the Destack app.",
        );
    }
}

/** Read an address, absolute within the space for a relative one, inside the view asked for. */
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

    // read a relative address within the space
    let absolute = parsed.data;
    const { account, path, state } = Address.parts(parsed.data);
    if (account === undefined) {
        const origin = SpaceAddress.origin(
            await context.spaceAddress(await context.requireSpace()),
        );
        absolute = Address.of({ account: origin.handle, path: [origin.space, ...path], state });
    }

    // refuse an unknown address
    const located = await context.resolve(absolute);

    // address the view asked for
    const addressed = view === undefined ? absolute : await context.address({ ...located, view });

    return present(addressed, `the address of '${located.object.id}'`);
}
