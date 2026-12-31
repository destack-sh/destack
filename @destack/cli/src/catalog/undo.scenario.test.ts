import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { create, line, open } from "../test/catalog.ts";
import { boardHome } from "../test/home.ts";

/** A revision as the command lists it. */
const REVISION = schema.looseObject({
    id: schema.string(),
    kind: schema.string(),
    parent: schema.looseObject({ type: schema.string() }),
});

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
            "error  cannot run 'undo' without a terminal: run 'destack undo <revision>' instead\n",
        ],
        undone: [0, "  ✓  “Plans” is back as it was\n", ""],
        twice: nothing,
        blocked: [1, "", `  ✕  “Notes” stays as it is\n     ${owner} changed it since\n`],
        titles: "Notes\n",
    });
});

test("undo a revision", async () => {
    // create a card, retitle it and move it to the trash
    const terminal = await open(boardHome);
    const id = await create(terminal, "Plans");
    await line(terminal, ["card", id, "edit", "--title", "Ideas"]);
    await line(terminal, ["card", id, "delete"]);

    // list the changes of cards, newest first
    const listed = await line(terminal, ["object:revisions", "--json"]);
    const [trashed, edited, created] = schema
        .array(REVISION)
        .parse(JSON.parse(listed.output))
        .filter(({ parent }) => parent.type === "card")
        .toSorted((left, right) => (left.id < right.id ? 1 : -1));

    // take back the deletion, then the title
    const undo = async (of: string | undefined) => {
        const { code, output, error } = await line(terminal, ["undo", of ?? ""]);

        return [code, output, error];
    };
    const restored = await undo(trashed?.id);
    const retitled = await undo(edited?.id);
    const titles = (await line(terminal, ["cards", "--fields", "title"])).output;
    expect({
        kinds: [trashed, edited, created].map((each) => each?.kind),
        restored,
        retitled,
        titles,
    }).toEqual({
        kinds: ["update", "update", "create"],
        restored: [0, "“Ideas” is back as it was\n", ""],
        retitled: [0, "“Plans” is back as it was\n", ""],
        titles: "Plans\n",
    });
});

test("read and revert a card at a version", async () => {
    // create a card and retitle it
    const terminal = await open(boardHome);
    const id = await create(terminal, "Plans");
    await line(terminal, ["card", id, "edit", "--title", "Ideas"]);
    const listed = await line(terminal, ["object:revisions", "--json"]);
    const [created, edited] = schema
        .array(REVISION)
        .parse(JSON.parse(listed.output))
        .filter(({ parent }) => parent.type === "card")
        .toSorted((left, right) => (left.id < right.id ? -1 : 1));
    const first = present(created, "the creation").id;
    const second = present(edited, "the edit").id;

    // move the card to the trash
    await line(terminal, ["card", id, "delete"]);

    // read the card as each change left it
    const run = async (...words: string[]) => {
        const { code, output, error } = await line(terminal, words);

        return [code, output, error];
    };
    const title = async (at: string) => {
        const { output } = await line(terminal, ["card", id, "--at", at, "--json"]);

        return schema.looseObject({ title: schema.string() }).parse(JSON.parse(output)).title;
    };
    expect([await title(first), await title(second)]).toEqual(["Plans", "Ideas"]);

    // list the cards as the first change left them
    expect(await run("cards", "--at", first, "--fields", "title")).toEqual([0, "Plans\n", ""]);

    // refuse a word that is no version, and a version to follow or to write
    expect([
        await run("card", id, "--at", "yesterday"),
        await run("card", id, "--at", first, "--watch"),
        await run("card", id, "edit", "--at", first, "--title", "Notes"),
    ]).toEqual([
        [
            2,
            "",
            "error  option '--at' 'yesterday' is invalid: must be the identifier of a revision or a checkpoint\n",
        ],
        [2, "", "error  option '--watch' is invalid: a version does not change\n"],
        [2, "", `error  command 'destack card ${id} edit' is invalid: does not support '--at'\n`],
    ]);

    // restore the card as it was before the edit
    await line(terminal, ["card", id, "restore"]);
    expect(await run("card", id, "revert", "--at", first)).toEqual([
        0,
        `Restore: done ${id}\n`,
        "",
    ]);
    expect(await run("cards", "--fields", "title")).toEqual([0, "Plans\n", ""]);
});
