import { LOSS_WAIT } from "@destack/environment";
import { boardHome } from "../test/home.ts";
import { card } from "@example/board/object";
import { DEFAULT_PAGE_LIMIT } from "@destack/object";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines } from "../test/cli.ts";
import { counted, create, line, open } from "../test/catalog.ts";

test("find an account by its title beside its handle", async () => {
    // read the owner's account by its identifier
    const terminal = await open();
    const { account } = terminal.computer.world.owner;
    const Account = schema.looseObject({
        id: schema.string(),
        handle: schema.string(),
        name: schema.string(),
    });
    const read = async (word: string) => {
        const { output, error } = await line(terminal, ["account", word, "--json"]);
        expect(error).toBe("");

        return Account.parse(JSON.parse(output));
    };
    const { handle, name } = await read(account);

    // expect the same account by its handle, and by its name in capitals, which no handle has
    const found = [await read(handle), await read(name.toUpperCase())];
    expect(found.map(({ id }) => id)).toEqual([account, account]);
});

test("create a repository", async () => {
    // create a platform repository in the owner's forge
    const terminal = await open();
    const { owner } = terminal.computer.world;
    const { account } = owner;
    const repository = ["--account", account, "--name", "site", "--hosting", "platform"];
    // list the registry's repositories after creating one
    const created = await line(terminal, ["repository", "new", ...repository, "--json"]);
    const listed = await line(terminal, ["repositories", "--json"]);
    const named = ["--account", "owner", "--name", "docs", "--hosting", "platform"];
    const refused = await line(terminal, ["repository", "new", ...named]);
    const Repository = schema.looseObject({ name: schema.string(), hosting: schema.string() });

    // expect the repository created, and listed by its name and hosting
    expect({
        created: [created.code, created.error, Repository.parse(JSON.parse(created.output)).name],
        listed: schema
            .array(Repository)
            .parse(JSON.parse(listed.output))
            .map(({ name, hosting }) => [name, hosting]),
        // refuse a handle no account has
        refused: [refused.code, refused.error.trim()],
    }).toEqual({
        created: [0, "", "site"],
        listed: [["site", "platform"]],
        refused: [
            1,
            "error  account 'owner' not found: pass an identifier or a title, as 'accounts' lists them\nreason  @destack/object OBJECT_NOT_FOUND",
        ],
    });
});

test("move a deleted repository to the trash", async () => {
    // create a repository, then delete it
    const terminal = await open();
    const { account } = terminal.computer.world.owner;
    const repository = ["--account", account, "--name", "site", "--hosting", "platform"];
    const created = await line(terminal, ["repository", "new", ...repository, "--json"]);
    const { id } = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created.output));
    const deleted = await line(terminal, ["repository", id, "delete"]);
    const updated = await line(terminal, ["repository", id, "update", "--name", "docs"]);

    // expect the trash receipt, then a refusal with the restore hint
    expect({
        deleted: [deleted.code, deleted.output, deleted.error],
        updated: [updated.code, updated.error],
    }).toEqual({
        deleted: [0, `Moved  repository 'site' to the trash ${id}\n`, ""],
        updated: [
            1,
            `error  cannot change repository '${id}': in the trash, so call 'restore' first\nreason  @destack/object OBJECT_BLOCKED\n`,
        ],
    });
});

test("watch objects", async () => {
    // watch the cards, then create one
    const terminal = await open(boardHome);
    const watching = terminal.start(["--space", "home", "cards", "--watch", "--json"]);
    await watching.waitLines(1);
    const id = await create(terminal, "Plans");
    await watching.waitLines(2);

    // stop watching as Ctrl-C does
    watching.interrupt();
    const { code, output, error } = await watching.result;
    const stored = await terminal.object(card, "work", id);

    // print the created card as a JSON line
    expect({ code, lines: jsonLines(output), error }).toEqual({
        code: 130,
        lines: [[], [stored]],
        error: "",
    });
});

test("change a watched card with keys, through a lost connection", async () => {
    // open two cards on a wide terminal that types one key at a time
    const terminal = await open(boardHome);
    const first = await create(terminal, "First");
    const second = await create(terminal, "Second");
    const typed = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const watching = terminal.start(["--space", "home", "cards", "--watch"], {
        stdin: new ReadableStream<Uint8Array>({ start: typed.resolve }),
        terminal: { columns: 120, rows: 24 },
    });
    const keyboard = await typed.promise;
    const type = (keys: string) => keyboard.enqueue(new TextEncoder().encode(keys));
    // read the last screen's lines with text, with short names and without the preview
    const screen = () =>
        (watching.output().split("\u001b[J").at(-1) ?? "")
            .replaceAll(first, "card-1")
            .replaceAll(second, "card-2")
            .replaceAll(/@account-\w+…/gu, "@owner")
            .split("\n")
            .map((each) =>
                each
                    .replace(/ *│.*$/u, "")
                    .replace(/ {2,}/gu, "  ")
                    .trimEnd(),
            )
            .filter((each) => each !== "" && !each.includes("─"));
    const shows = (text: string) => watching.waitOutput(() => screen().includes(text));
    await shows("  Cards  Table  ● live");

    // retitle the second card with the first action of its palette
    type("j");
    type(":");
    await shows("  Retitle to Ideas");
    type("\r");
    await shows("  Retitle to Ideas: 1 card");
    await watching.waitOutput(() => screen().some((each) => each.startsWith("▎")));
    const changed = screen();

    // lose the computer for longer than a loss waits, reach it again, and quit
    const { simulation } = terminal.computer.world;
    const { network } = simulation;
    network.isolate(terminal.computer.node);
    await simulation.sleep(LOSS_WAIT);
    await shows("  Cards  Table  ● offline");
    network.rejoin(terminal.computer.node);
    await shows("  Cards  Table  ● live");
    type("q");
    const { code, error } = await watching.result;

    // mark the changed card, and end well
    expect({ changed, code, error }).toEqual({
        changed: [
            "  Cards  Table  ● live",
            "  Title  Owner  ID",
            "  First  @owner  card-1",
            "▎ Ideas  @owner  card-2",
            "  2 cards",
            "  Retitle to Ideas: 1 card",
            "  ↑↓ move  : actions  space select  / filter  v layout  q quit",
        ],
        code: 0,
        error: "",
    });
});

test("watch every row past a list page", async () => {
    // create one card more than a list page holds by default
    const terminal = await open(boardHome);
    const count = DEFAULT_PAGE_LIMIT + 1;
    const titles = Array.from(
        { length: count },
        (_, index) => `Card ${String(index + 1).padStart(2, "0")}`,
    );
    for (const title of titles) {
        await create(terminal, title);
    }

    // watch the cards until interrupted
    const listed = await line(terminal, ["cards", "--json"]);
    const watching = terminal.start(["--space", "home", "cards", "--watch", "--json"]);
    await watching.waitLines(1);
    watching.interrupt();
    const watched = await watching.result;

    // list and watch every card
    expect({
        listed: counted(JSON.parse(listed.output)),
        watched: jsonLines(watched.output).map(counted),
        error: watched.error,
    }).toEqual({
        listed: count,
        watched: [count],
        error: "",
    });
});

test("create many cards with array and NDJSON input", async () => {
    // create cards from a JSON array
    const terminal = await open(boardHome);
    const arrayRun = await line(terminal, [
        "card",
        "create",
        "--input",
        JSON.stringify([{ title: "First" }, { title: "Second" }]),
        "--json",
    ]);
    const arrayRows = schema
        .array(schema.looseObject({ id: schema.string(), title: schema.string() }))
        .parse(JSON.parse(arrayRun.output));

    // create cards from NDJSON over stdin
    const streamRun = await terminal.run(
        ["--space", "home", "card", "create", "--input", "-", "--json"],
        {
            stdin: `${JSON.stringify({ title: "Third" })}\n${JSON.stringify({ title: "Fourth" })}\n`,
        },
    );
    const streamRows = jsonLines(streamRun.output).map((row) =>
        schema.looseObject({ id: schema.string(), title: schema.string() }).parse(row),
    );

    // refuse batch input on an object method
    const [first] = arrayRows;
    const refused = await line(terminal, [
        "card",
        present(first, "first created card").id,
        "update",
        "--input",
        JSON.stringify([{ title: "Nope" }]),
    ]);

    // verify all four cards were created in order and the object method refused batch input
    expect({
        array: [arrayRun.code, arrayRun.error, arrayRows.map((row) => row.title)],
        stream: [streamRun.code, streamRun.error, streamRows.map((row) => row.title)],
        refused: [refused.code, refused.error.trim()],
    }).toEqual({
        array: [0, "", ["First", "Second"]],
        stream: [0, "", ["Third", "Fourth"]],
        refused: [2, "error  option '--input' is invalid: batch input requires a scope method"],
    });
});
