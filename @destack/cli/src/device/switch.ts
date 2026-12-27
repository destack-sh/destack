import { argument, t } from "@destack/locale";
import { currentSpace } from "@destack/account/native";
import { present } from "@destack/schema";
import type { CommandBody } from "../command/command.ts";

/** Switch the space command lines act in without --space, or list the spaces to switch to. */
export const switchCommand: CommandBody = {
    arguments: [
        {
            name: "space",
            default: "",
            // offer the spaces of the person's accounts and those shared with them
            complete: async (context) => (await context.session()).spaces(),
        },
    ],
    isJson: true,
    async run({ arguments: { space: named }, isJson: json }, context) {
        // read the spaces without one, the current one first
        const { terminal } = context;
        const session = await context.session();
        const spaces = named === "" ? await session.spaces() : [];
        const current = named === "" ? await context.space() : undefined;
        const address = current === undefined ? undefined : await context.spaceAddress(current);
        const isAsking = named === "" && !json && terminal.isInteractive;

        // list them for a program, marking the current one, as git branch does
        if (named === "" && !isAsking) {
            const rows = spaces.map((space) => ({ space, isCurrent: space === address }));
            await terminal.print(
                json
                    ? JSON.stringify(rows)
                    : rows.map((row) => `${row.isCurrent ? "*" : " "} ${row.space}`).join("\n"),
            );

            return;
        }

        // ask a person for one, the current one first
        const choices = spaces
            .toSorted((one, other) => Number(other === address) - Number(one === address))
            .map((space) => ({ value: space, title: space }));
        const chosen = isAsking
            ? await terminal.prompt.choose<string>({ title: "Switch space", choices })
            : present(named, "the space argument");

        // resolve the space as the person names it, requiring one they can open
        const resolved = await context.find(chosen);
        const space = await context.spaceAddress(resolved);
        const client = await context.device();

        // set it as this computer's space
        await client.set(currentSpace, resolved);
        await terminal.print(
            json
                ? JSON.stringify({ space })
                : terminal.line("done", {
                      ...t`Switched to “${argument("space")}”`,
                      values: { space },
                  }),
        );
    },
};
