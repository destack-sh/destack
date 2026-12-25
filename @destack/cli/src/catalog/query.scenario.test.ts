import { boardHome, mentionHome } from "../test/home.ts";
import { card } from "@example/board/object";
import { nth, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { create, failure, line, open, refusal, Run, undoOf } from "../test/catalog.ts";

test("list and filter objects", async () => {
    // create three cards
    const terminal = await open(boardHome);
    const [plans, ideas] = [await create(terminal, "Plans"), await create(terminal, "Ideas")];
    await create(terminal, "Drafts");

    // list the cards as a person's table, a program's tab-separated rows, and JSON
    const table = await line(
        terminal,
        [
            "cards",
            "--title",
            "Ideas,Plans",
            "--where",
            "title != Drafts",
            "--sort=-title",
            "--limit",
            "5",
            "--fields",
            "id,title",
        ],
        true,
    );
    const rows = await line(terminal, [
        "cards",
        "--fields",
        "id,title",
        "--where",
        "title != Drafts",
        "--sort=title",
    ]);
    const json = await line(terminal, ["work:cards", "--where", "title = Plans", "--json"]);
    const words = await line(terminal, ["cards", "title:Plans", "--fields", "id,title"]);

    // list those created on a day, by a field's name as options write it
    const recent = ["created-at:today", "created-at<today"].map((filter) =>
        line(terminal, ["cards", filter, "--fields", "title", "--sort=title"]),
    );
    expect((await Promise.all(recent)).map(({ output, error }) => [output, error])).toEqual([
        ["Drafts\nIdeas\nPlans\n", ""],
        ["", ""],
    ]);

    // expect the matching cards in order, each as stored
    expect([table.output, rows.output, json.output, words.output]).toEqual([
        [
            "  ID                                         Title",
            `  ${"─".repeat(41)}  ${"─".repeat(5)}`,
            `  ${plans}  Plans`,
            `  ${ideas}  Ideas`,
            "",
            "  2 cards",
            "",
        ].join("\n"),
        `${ideas}\tIdeas\n${plans}\tPlans\n`,
        `${JSON.stringify([await terminal.object(card, "work", plans)])}\n`,
        `${plans}\tPlans\n`,
    ]);
});

test("group a view", async () => {
    // create two cards
    const terminal = await open(boardHome);
    await create(terminal, "Plans");
    await create(terminal, "Ideas");

    // draw the cards as a board by owner, then its named fields as a table
    const grouped = ["cards", "--display", "board", "--group", "owner"];
    const board = await line(terminal, grouped, true);
    const fields = await line(terminal, [...grouped, "--fields", "title", "--sort=title"]);

    // ask for a calendar, then a board without groups
    const calendar = await line(terminal, ["cards", "--display", "calendar", "--json"]);
    const ungrouped = await line(terminal, ["cards", "--display", "board", "--json"]);

    // expect one column for the owner, headed by their handle, the titles and both refusals
    expect([board.output, fields.output, calendar.error, ungrouped.error]).toEqual([
        [`  @${terminal.computer.world.owner.handle} 2`, "  Plans", "  Ideas", ""].join("\n"),
        "Ideas\nPlans\n",
        failure(
            "BAD_REQUEST",
            "layout 'calendar' is invalid: 'cards' draw as 'table, list, board'",
        ),
        failure(
            "BAD_REQUEST",
            "layout 'table' is invalid: a board groups its objects, so give --group <fields>",
        ),
    ]);
});

test("save a list as a layout and show it again", async () => {
    // create two cards, then save one as a filtered table under a title
    const terminal = await open(boardHome);
    await create(terminal, "Plans");
    await create(terminal, "Ideas");
    const filtered = ["cards", "title:Plans", "--fields", "title"];
    const saved = await line(terminal, [...filtered, "--save", "Meine Pläne"]);

    // show it by its title and its name, then save every card under the same title
    const titled = await line(terminal, ["cards", "--layout", "Meine Pläne"]);
    const named = await line(terminal, ["cards", "--layout", "meine-plane"]);
    const again = await line(terminal, [
        "cards",
        "--fields",
        "title",
        "--sort=title",
        "--save",
        "Meine Pläne",
    ]);
    const replaced = await line(terminal, ["cards", "--layout", "meine-plane"]);

    // save over a layout the type offers, and under a title without letters
    const taken = await line(terminal, ["cards", "--save", "Table", "--json"]);
    const unnamed = await line(terminal, ["cards", "--save", "!", "--json"]);

    expect([
        saved.error,
        saved.output,
        titled.output,
        named.output,
        again.error,
        replaced.output,
        taken.error,
        unnamed.error,
    ]).toEqual([
        "",
        "Plans\n",
        "Plans\n",
        "Plans\n",
        "",
        "Ideas\nPlans\n",
        failure(
            "BAD_REQUEST",
            "layout 'table' is invalid: 'cards' offer it, so give another title",
        ),
        failure(
            "BAD_REQUEST",
            "layout title '!' is invalid: takes a letter from a to z or a digit",
        ),
    ]);
});

test("offer installed nouns", async () => {
    // open the work board with mention published by example
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });

    // list the work cards and the archive's cards before the archive's install
    const listed = async (words: string[]) => {
        const { code, output, error } = await line(terminal, words);

        return [code, output.trim(), error.trim()];
    };
    const before = [await listed(["cards", "--json"]), await listed(["archive:cards", "--json"])];

    // install as the archive another package declaring cards
    await terminal.install("mention", "archive");

    // refuse the bare nouns, and list a qualified one
    const after = [
        await listed(["cards"]),
        await listed(["card", "card-01996ab0-0000-7000-8000-0000000000d1"]),
        await listed(["archive:cards", "--json"]),
    ];
    expect({ before, after }).toEqual({
        before: [
            [0, "[]", ""],
            [2, "", failure("BAD_REQUEST", "unknown command destack archive:cards").trim()],
        ],
        after: [
            [
                2,
                "",
                "error  noun 'cards' is invalid: ambiguous, so use one of 'archive:cards, work:cards'",
            ],
            [
                2,
                "",
                "error  noun 'card' is invalid: ambiguous, so use one of 'archive:card, work:card'",
            ],
            [0, "[]", ""],
        ],
    });
});

test("remark on a card by its number", async () => {
    // install the numbered cards beside the work board, and create one
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    const created = await line(terminal, ["archive:card", "new", "--title", "Launch", "--json"]);
    const { id } = Run.parse(JSON.parse(created.output));

    // remark on it by its number, then by a key it never had
    const remark = ["remark", "new", "--body", "Ship it", "--json", "--parent"];
    const filed = await line(terminal, [...remark, "CARD-1"]);
    const refused = await line(terminal, [...remark, "WORK-1"]);

    // expect the remark under the card, and the key named
    const { parent } = schema
        .looseObject({ parent: schema.looseObject({ type: schema.string(), id: schema.string() }) })
        .parse(JSON.parse(filed.output));
    expect([parent.type, parent.id, refused.code, refused.error]).toEqual([
        "card",
        id,
        1,
        refusal("NOT_FOUND", "@destack/object OBJECT_NOT_FOUND", "card 'WORK-1' not found"),
    ]);
});

test("read a remark's text from standard input", async () => {
    // install the numbered cards beside the work board, and create one
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    await line(terminal, ["archive:card", "new", "--title", "Launch"]);

    // remark once under the card, then twice in a batch, each with the text given
    const remark = ["--space", "home", "remark", "new", "--body-file", "-", "--json"];
    const Remark = schema.looseObject({ parent: schema.jsonObject(), body: schema.json() });
    const once = await terminal.run([...remark, "--parent", "CARD-1"], { stdin: "Ship **it**" });
    const { parent, body } = Remark.parse(JSON.parse(once.output));
    const input = JSON.stringify([{ parent }, { parent }]);
    const batch = await terminal.run([...remark, "--input", input], { stdin: "Ship **it**" });
    const bodies = schema.array(Remark).parse(JSON.parse(batch.output));

    // expect the text in every remark
    expect([body, ...bodies.map((each) => each.body)]).toEqual(
        Array.from({ length: 3 }, () => [
            { node: { type: "paragraph", value: null, depth: 0 } },
            { text: "Ship " },
            { text: "it", marks: { bold: true } },
        ]),
    );
});

test("replace a passage of a remark's text", async () => {
    // remark on a card
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    await line(terminal, ["archive:card", "new", "--title", "Launch"]);
    const remark = ["remark", "new", "--parent", "CARD-1", "--body", "Ship **it** now", "--json"];
    const Remark = schema.looseObject({ id: schema.string(), body: schema.json() });
    const { id } = Remark.parse(JSON.parse((await line(terminal, remark)).output));

    // replace a bold passage by its plain words, then refuse one it does not have
    const splice = ["remark", id, "splice", "--body"];
    await line(terminal, [...splice, "the *site*", "--find", "it"]);
    const refused = await line(terminal, [...splice, "later", "--find", "tomorrow", "--json"]);
    const read = await line(terminal, ["remark", id, "--json"]);

    expect([Remark.parse(JSON.parse(read.output)).body, refused.code, refused.error]).toEqual([
        [
            { node: { type: "paragraph", value: null, depth: 0 } },
            { text: "Ship the " },
            { text: "site", marks: { italic: true } },
            { text: " now" },
        ],
        1,
        refusal(
            "BAD_REQUEST",
            "@destack/object TEXT_EDIT_INVALID",
            "passage is invalid: not found",
        ),
    ]);
});

test("change several objects at once, and undo each change", async () => {
    // create a card with a remark on it in one batch
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    const calls = [
        { object: "archive:card", method: "create", input: { title: "Launch" }, as: "launch" },
        { object: "remark", method: "create", input: { parent: "$launch", body: "Price it" } },
    ];
    const batch = await line(terminal, ["batch", "--input", JSON.stringify(calls), "--json"]);

    // refuse a batch whole for one wrong call, and one that removes an app
    const wrong = [calls[0], { object: "remark", method: "create", input: { body: "Lost" } }];
    const refused = await line(terminal, ["batch", "--input", JSON.stringify(wrong)]);
    const removal = { object: "installation", method: "delete", id: "archive" };
    const unasked = await line(terminal, ["batch", "--input", JSON.stringify(removal)]);
    const cards = await line(terminal, ["archive:cards", "--fields", "title"]);

    // read what the batch created
    const { results } = schema
        .looseObject({ results: schema.array(schema.looseObject({ id: schema.string() })) })
        .parse(JSON.parse(batch.output));

    // edit the remark on a terminal, and run the undo it names
    const { id } = nth(results, 1);
    const Remark = schema.looseObject({
        body: schema.array(schema.looseObject({ text: schema.string().exactOptional() })),
    });
    const read = async () => {
        const { output } = await line(terminal, ["remark", id, "--json"]);

        return Remark.parse(JSON.parse(output))
            .body.map(({ text = "" }) => text)
            .join("");
    };
    const created = await read();
    const edited = await line(terminal, ["remark", id, "update", "--body", "Ship it"], true);
    const changed = await read();
    const undone = await line(terminal, undoOf(edited));

    // edit it in a batch on a terminal, and run the undo it names
    const edit = { object: "remark", method: "update", id, input: { body: "Costs" } };
    const batched = await line(terminal, ["batch", "--input", JSON.stringify(edit)], true);
    const costs = await read();
    const reverted = await line(terminal, undoOf(batched));

    const restored = await read();

    // say what each call did, for a program too
    const named = [
        { object: "archive:card", method: "create", input: { title: "Costs" } },
        { object: "remark", method: "update", id, input: { body: "Costs less" } },
    ];
    const said = await line(terminal, ["batch", "--input", JSON.stringify(named)]);

    // name no undo for a creation that has no delete
    const more = { object: "archive:card", method: "create", input: { title: "Extra" } };
    const lasting = await line(terminal, ["batch", "--input", JSON.stringify(more)], true);
    expect({
        batch: [batch.code, batch.error],
        created,
        refused: [refused.code, refused.error],
        unasked: [unasked.code, unasked.error],
        cards: cards.output,
        said: [said.output, said.error],
        changed,
        batched: [costs, reverted.code, reverted.error],
        lasting: [lasting.code, lasting.output.includes(" undo --request ")],
        undone: [undone.code, undone.error],
        restored,
    }).toEqual({
        batch: [0, ""],
        created: "Price it",
        refused: [
            1,
            "error  BAD_REQUEST: calls[1]: invalid input: parent: invalid input: expected object, received undefined\n",
        ],
        unasked: [
            1,
            "error  cannot run 'delete' in a batch: run 'destack installation archive delete --yes' instead\n",
        ],
        cards: "Launch\n",
        said: [`Created  card 'Costs' CARD-2\nUpdated  remark ${id}\n`, ""],
        changed: "Ship it",
        batched: ["Costs", 0, ""],
        lasting: [0, false],
        undone: [0, ""],
        restored: "Price it",
    });
});
