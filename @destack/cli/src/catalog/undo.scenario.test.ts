import { expect, test } from "@destack/test";
import { create, line, open } from "../test/catalog.ts";
import { boardHome } from "../test/home.ts";

test("undo the last change", async () => {
    // create a card
    const terminal = await open(boardHome);
    const id = await create(terminal, "Plans");
    const undo = async (isTerminal = true) => {
        const { code, output, error } = await line(terminal, ["undo"], isTerminal);

        return [code, output, error];
    };
    const edit = (title: string, isTerminal: boolean) =>
        line(terminal, ["card", id, "edit", "--title", title], isTerminal);

    // take an edit back once, and refuse a program
    const none = await undo();
    await edit("Ideas", true);
    const program = await undo(false);
    const undone = await undo();
    const twice = await undo();

    // keep an edit that a program changed since
    await edit("Ideas", true);
    await edit("Notes", false);
    const blocked = await undo();

    // tell what became of each, over the card's last title
    const titles = (await line(terminal, ["cards", "--fields", "title"])).output;
    const owner = `@${terminal.computer.world.owner.handle}`;
    const nothing = [0, `  ○  Nothing to undo in ${owner}\n`, ""];
    expect({ none, program, undone, twice, blocked, titles }).toEqual({
        none: nothing,
        program: [
            1,
            "",
            "error  cannot run 'undo' without a terminal: run 'destack <object> <id> undo --request <id>' instead\n",
        ],
        undone: [0, "  ✓  “Plans” is back as it was\n", ""],
        twice: nothing,
        blocked: [1, "", `  ✕  “Notes” stays as it is\n     ${owner} changed it since\n`],
        titles: "Notes\n",
    });
});
