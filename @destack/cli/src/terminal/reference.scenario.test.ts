import { space, user } from "@destack/account/object";
import { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import { card } from "../../../machine/tests/fixture/board/src/object/card.ts";
import { create, line, open } from "../test/catalog.ts";
import { boardHome } from "../test/home.ts";

/** A person whose account no universe has. */
const GONE = user.identifier("user-01a0f4c2-c400-7000-8000-000000000001");

test("list and show an object whose creator and owner are gone", async () => {
    // give a card to a person without an account
    const terminal = await open(boardHome);
    const id = await create(terminal, "Plans");
    const { machine, world } = terminal.computer;
    const home = space.identifier(`space-${Identifier.uuid(world.owner.home)}`);
    const { database } = await machine.space(home);
    await database.transaction(async (transaction) => {
        await transaction.update(card.table).set({ createdById: GONE, ownerId: GONE });
    });

    // read it as a program and on a terminal
    const fields = ["cards", "--fields", "title,createdBy,owner"];
    expect({
        list: await line(terminal, fields),
        terminal: await line(terminal, fields, true),
        card: await line(terminal, ["card", id]),
    }).toEqual({
        list: { code: 0, output: `Plans\t${GONE}\t${GONE}\n`, error: "" },
        terminal: {
            code: 0,
            output: [
                "     Title   Author                    Owner",
                `     Plans   user-01a0f4c2-c400-700…   ${GONE}`,
                "",
                "     1 card",
                "",
            ].join("\n"),
            error: "",
        },
        card: { code: 0, output: `id\t${id}\ntitle\tPlans\nowner\t${GONE}\n`, error: "" },
    });
});
