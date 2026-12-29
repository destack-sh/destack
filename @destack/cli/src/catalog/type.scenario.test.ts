import { boardHome, mentionHome } from "../test/home.ts";
import { join } from "node:path";
import { card } from "@example/board/object";
import { PART_BYTES } from "@destack/object";
import { placement } from "@destack/account/object";
import { InstallationId } from "@destack/access";
import { TestMachine } from "@destack/universe/test";
import { present, schema } from "@destack/schema";
import { expect, onTestFinished, single, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { jsonLines, TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import {
    BUCKET,
    counted,
    create,
    failure,
    LAPTOP_ORIGIN,
    line,
    open,
    refusal,
    Run,
} from "../test/catalog.ts";

test("call cards from the command line", async () => {
    // open the owner's home with the work board installed
    const terminal = await open(boardHome);
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-cli-card-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const printedOf = async (id: string) => ({
        code: 0,
        output: `${JSON.stringify(await terminal.object(card, "work", id))}\n`,
        error: "",
    });

    // create, retitle and get a card by its noun, then get it by its plural
    const id = await create(terminal, "Plans");
    const created = await terminal.object(card, "work", id);
    const updated = await line(terminal, [
        "card",
        id,
        "update",
        "--title",
        "Ideas",
        "--revision",
        "1",
        "--json",
    ]);
    const got = await line(terminal, ["work:card", id, "--json"]);
    const plural = await line(terminal, ["cards", id, "--json"]);

    // refuse an update at a revision the card moved past
    const conflict = await line(terminal, [
        "card",
        id,
        "update",
        "--title",
        "Drafts",
        "--revision",
        "1",
        "--json",
    ]);

    // create one card from standard input and one from a file, and one through the plural
    const input = join(directory, "input.json");
    await files.writeTextFile(input, JSON.stringify({ title: "Ideas" }));
    const createFrom = ["--space", "home", "card", "create", "--json", "--input"];
    const fromInput = [
        await terminal.run([...createFrom, "-"], { stdin: JSON.stringify({ title: "Plans" }) }),
        await terminal.run([...createFrom, `@${input}`]),
    ];
    const inputIds = fromInput.map(({ output }) => Run.parse(JSON.parse(output)).id);
    const pluralNew = await line(terminal, ["cards", "new", "Plans", "--json"]);

    // refuse invalid words and an app without a grant
    const refused = async (words: string[]) => {
        const { code, error } = await line(terminal, words);

        return [code, error.trim()];
    };
    const invalid = [
        await refused(["cards", "--limit", "0"]),
        await refused(["cards", "--sort", "-title"]),
        await refused(["card", "list"]),
        await refused(["card", id, "can", "read", "--app", "work"]),
        await refused(["access-request", "new", "--object", id]),
    ];
    const work = await InstallationId.of(
        { id: schema.string().parse(created["scope"]) },
        "work",
        terminal.computer.environment.crypto,
    );

    // run an action once it applies, then refused, and an action without a target
    const action = await create(terminal, "Plans");
    const retitled = await line(terminal, [
        "card",
        action,
        "retitle-ideas",
        "--revision",
        "1",
        "--json",
    ]);
    const again = await line(terminal, [
        "card",
        action,
        "retitle-ideas",
        "--revision",
        "2",
        "--json",
    ]);
    const targetless = await line(terminal, ["card", "new-ideas", "--json"]);
    const targetlessId = Run.parse(JSON.parse(targetless.output)).id;

    // watch a card while it is retitled, then stop as Ctrl-C does
    const watched = await create(terminal, "Plans");
    const watching = terminal.start(["--space", "home", "card", watched, "--watch", "--json"]);
    await watching.waitLines(1);
    const before = await terminal.object(card, "work", watched);
    await line(terminal, ["card", watched, "update", "--title", "Ideas", "--revision", "1"]);
    await watching.waitLines(2);
    watching.interrupt();
    const watch = await watching.result;
    const after = await terminal.object(card, "work", watched);

    // create a card with a picture longer than one part, download it over another file, then clear it
    const picture = join(directory, "Lisboa é.JPG");
    const bytes = new Uint8Array(PART_BYTES + 1000).map((_, place) => place % 251);
    await files.writeFile(picture, bytes);
    const text = join(directory, "notes.txt");
    await files.writeTextFile(text, "notes");
    const send = (...words: readonly string[]) =>
        line(terminal, ["card", "create", "--title", "Lisbon", ...words, "--json"]);
    const made = schema
        .looseObject({ id: schema.string(), cover: schema.looseObject({}) })
        .parse(JSON.parse((await send("--cover", picture)).output));
    const copy = join(directory, "copy.jpg");
    await files.writeTextFile(copy, "old");
    const download = (...words: readonly string[]) =>
        line(terminal, ["card", made.id, "download", ...words, "--json"]);
    const saved = await download("--output", copy);
    const named = await download("cover", "--output", copy);
    const folder = join(directory, "saved");
    await files.mkdir(folder);
    const into = await download("--output", folder);
    const repeated = await download("--output", folder);
    const unknown = await download("photo");
    const cleared = await line(terminal, ["card", made.id, "update", "--cover", "null", "--json"]);
    const without = await download();
    const typo = await line(terminal, ["card", made.id, "updat", "--json"]);
    const { signature, parts, ...cover } = made.cover;

    // print the root's help, and the help of the cards' commands
    const root = await line(terminal, []);

    const stored = await terminal.object(card, "work", id);
    expect({
        created,
        updated,
        got,
        plural,
        conflict,
        fromInput,
        inputTitles: (
            await Promise.all(inputIds.map((each) => terminal.object(card, "work", each)))
        ).map((row) => schema.looseObject({ title: schema.string() }).parse(row).title),
        pluralNew: pluralNew.code,
        invalid,
        retitled,
        again,
        targetless,
        watch: { code: watch.code, lines: jsonLines(watch.output), error: watch.error },
        cover,
        isSigned: typeof signature,
        parts: schema.array(schema.string()).parse(parts).length,
        saved: schema.json().parse(JSON.parse(saved.output)),
        named: named.code,
        isSame: (await files.readFile(copy)).toHex() === bytes.toHex(),
        into: schema.json().parse(JSON.parse(into.output)),
        isSameInto: (await files.readFile(join(folder, "Lisboa é.JPG"))).toHex() === bytes.toHex(),
        intoAgain: repeated.error,
        unknown: unknown.error,
        cleared: schema.looseObject({ cover: schema.json() }).parse(JSON.parse(cleared.output))
            .cover,
        without: without.error,
        typo: typo.error,
        missing: (await send("--cover", "/none.png")).error,
        folder: (await send("--cover", directory)).error,
        wrong: (await send("--cover", text)).error,
        root,
        groups: root.output.split("\n").slice(0, 18),
        card: (await line(terminal, ["card", "--help"])).output,
        shown: (await line(terminal, ["card", "--help"], true)).output,
        create: (await line(terminal, ["card", "create", "--help"])).output,
    }).toEqual({
        created: { ...stored, title: "Plans", revision: 1 },
        updated: { code: 0, output: `${JSON.stringify(stored)}\n`, error: "" },
        got: { code: 0, output: `${JSON.stringify(stored)}\n`, error: "" },
        plural: { code: 0, output: `${JSON.stringify(stored)}\n`, error: "" },
        conflict: {
            code: 1,
            output: "",
            error: refusal(
                "CONFLICT",
                "@destack/object REVISION_CONFLICT",
                "cannot update card: its revision changed",
            ),
        },
        fromInput: await Promise.all(inputIds.map(printedOf)),
        inputTitles: ["Plans", "Ideas"],
        pluralNew: 0,
        invalid: [
            [2, "error  option '--limit' is invalid: takes a positive whole number"],
            [
                2,
                "error  option '--sort' is invalid: takes a value, so write '--sort=<value>' when the value starts with a dash",
            ],
            [
                1,
                "error  card 'list' not found: pass an identifier or a title, as 'cards' lists them\nreason  @destack/object OBJECT_NOT_FOUND",
            ],
            [
                1,
                `error  user '${terminal.login.subject.id}' is forbidden: missing grant for installation '${work}'\nreason  @destack/access GRANT_DENIED`,
            ],
            [
                1,
                `error  object '${id}' is invalid: must be shared by role\nreason  @destack/object OBJECT_INVALID`,
            ],
        ],
        retitled: await printedOf(action),
        again: {
            code: 1,
            output: "",
            error: failure(
                "PRECONDITION_FAILED",
                `cannot run 'retitle-ideas' on card '${action}': does not apply`,
            ),
        },
        targetless: await printedOf(targetlessId),
        // print the card as created, then as retitled, and exit as interrupted
        watch: { code: 130, lines: [before, after], error: "" },
        cover: { name: "Lisboa é.JPG", image: null, size: bytes.byteLength, type: "image/jpeg" },
        isSigned: "string",
        parts: 2,
        saved: { path: copy, size: bytes.byteLength, type: "image/jpeg" },
        named: 0,
        isSame: true,
        into: { path: join(folder, "Lisboa é.JPG"), size: bytes.byteLength, type: "image/jpeg" },
        isSameInto: true,
        intoAgain: failure(
            "BAD_REQUEST",
            `file '${join(folder, "Lisboa é.JPG")}' is invalid: exists already, so give another --output`,
        ),
        unknown: failure("BAD_REQUEST", "file 'photo' is invalid: 'card' has 'cover'"),
        cleared: null,
        without: failure("BAD_REQUEST", `card '${made.id}' is invalid: missing file for 'cover'`),
        // suggest the method a typo after an id is near
        typo: failure(
            "NOT_FOUND",
            `command 'destack card ${made.id} updat' not found`,
            `destack card ${made.id} update`,
        ),
        missing: failure(
            "BAD_REQUEST",
            "option '--cover' file '/none.png' is invalid: does not exist",
        ),
        folder: failure(
            "BAD_REQUEST",
            `option '--cover' file '${directory}' is invalid: not a file`,
        ),
        wrong: failure(
            "BAD_REQUEST",
            `option '--cover' file '${text}' is invalid: wrong file type 'text/plain'`,
        ),
        root: await line(terminal, ["help"]),
        // greet the person where they act, then list the first commands under three heads
        groups: [
            `     Destack   ${import.meta.destack.package.version}   owner@example.test in @${terminal.computer.world.owner.handle}`,
            "",
            `     @${terminal.computer.world.owner.handle}`,
            "     search    Search the space",
            "     install   Add an app",
            "     undo      Undo the last change",
            "",
            "     Package",
            "     new       Create a package",
            "     dev       Develop a package",
            "     test      Test a package",
            "     publish   Publish a package",
            "",
            "     Account",
            "     logout    Sign out",
            "     status    Show your account and computer",
            "     switch    Switch space",
            "     setting   Change settings",
        ],
        card: `     card   Show or change cards

     new                  New card
     <id>                 Show the card
     <id> edit            Edit
     <id> delete          Delete
     <id> restore         Restore

     <id> delete-file     Delete file
     <id> invite          Invite
     <id> share           Share
     <id> unshare         Unshare

     create-template      New template
     new-ideas            New Ideas Card
     <id> download        Download a file
     <id> pin             Pin
     <id> copy            Duplicate
     <id> purge           Delete forever
     <id> merge           Merge
     <id> unmerge         Separate
     <id> save-template   Save as template
     <id> repeat          Repeat
     <id> revert          Restore
     <id> series          Read series
     <id> detach          Stop syncing
     <id> attach          Sync again
     <id> undo            Undo
     <id> retitle-ideas   Retitle to Ideas
     <id> can             Check access
`,
        shown: `     card   Show or change cards

     new                  New card
     <id>                 Show the card
     <id> edit            Edit
     <id> delete          Delete
     <id> restore         Restore

     <id> delete-file     Delete file
     <id> invite          Invite
     <id> share           Share
     <id> unshare         Unshare

     create-template      New template
     new-ideas            New Ideas Card
     <id> download        Download a file
     <id> pin             Pin
     <id> copy            Duplicate
     <id> purge           Delete forever
     <id> merge           Merge
     <id> save-template   Save as template
     <id> repeat          Repeat
     <id> retitle-ideas   Retitle to Ideas
     <id> can             Check access
`,
        create: `     card create [title]   New card

     --template id
     --title text
     --cover photo.jpg
     --input @file       JSON input
     --json              Print JSON
     --help              Show help
`,
    });
});

test("find a card by its title", async () => {
    // create a card titled once and two titled alike
    const terminal = await open(boardHome);
    const plans = await create(terminal, "Plans");
    const ideas = [await create(terminal, "Ideas"), await create(terminal, "Ideas")];

    // find a title in any case, then refuse an ambiguous and a missing one
    const shown = await line(terminal, ["card", "plans", "--json"]);
    const outcome = async (words: string[]) => {
        const { code, error } = await line(terminal, words);

        return [code, error.trim()];
    };

    // expect the card and both refusals
    expect({
        shown: [shown.code, Run.parse(JSON.parse(shown.output)).id],
        ambiguous: await outcome(["card", "ideas"]),
        missing: await outcome(["card", "drafts"]),
    }).toEqual({
        shown: [0, plans],
        ambiguous: [
            2,
            `error  card 'ideas' is invalid: '${ideas[0]}', '${ideas[1]}' have this title, so pass an identifier`,
        ],
        missing: [
            1,
            "error  card 'drafts' not found: pass an identifier or a title, as 'cards' lists them\nreason  @destack/object OBJECT_NOT_FOUND",
        ],
    });
});

test("search tags by words", async () => {
    // create two tags in a home, reading the first by its identifier
    const terminal = await open(boardHome);
    const add = async (name: string) =>
        await line(terminal, ["tag", "new", "--name", name, "--json"]);
    const { id } = Run.parse(JSON.parse((await add("Garden plans")).output));
    await add("Garden");

    // expect a word, several words and none matching to list, and an identifier to show one
    const list = async (...words: string[]) => {
        const { output, error } = await line(terminal, ["tags", ...words, "--json"]);
        const found = schema
            .array(schema.looseObject({ name: schema.string() }))
            .parse(JSON.parse(output));

        return [found.map(({ name }) => name).toSorted(), error];
    };
    const shown = await line(terminal, ["tags", id, "--json"]);
    expect({
        word: await list("garden"),
        filter: await list("name:Garden"),
        words: await list("garden", "plans"),
        none: await list("kitchen"),
        shown: Run.parse(JSON.parse(shown.output)).id,
    }).toEqual({
        word: [["Garden", "Garden plans"], ""],
        filter: [["Garden", "Garden plans"], ""],
        words: [["Garden plans"], ""],
        none: [[], ""],
        shown: id,
    });
});

test("copy and template a card from the command line", async () => {
    // create a card on the work board
    const terminal = await open(boardHome);
    const id = await create(terminal, "Plans");

    // copy it, save it as a template, then create a card from the template
    const copy = await line(terminal, ["card", id, "copy"]);
    const saved = await line(terminal, ["card", id, "save-template", "--title", "Plan", "--json"]);
    expect({ code: saved.code, error: saved.error }).toEqual({ code: 0, error: "" });
    const template = Run.parse(JSON.parse(saved.output)).id;
    const created = await line(terminal, [
        "card",
        "create",
        "--template",
        template,
        "--title",
        "Plans v2",
        "--json",
    ]);

    // list the live cards and the templates by title
    const titles = async (words: readonly string[]) =>
        schema
            .array(schema.looseObject({ title: schema.string() }))
            .parse(JSON.parse((await line(terminal, [...words, "--json"])).output))
            .map((row) => row.title)
            .toSorted();
    const live = await titles(["cards"]);
    const templates = await titles(["cards", "--phase", "template"]);

    // find the copy beside its source
    const rows = schema
        .array(schema.looseObject({ id: schema.string(), title: schema.string() }))
        .parse(JSON.parse((await line(terminal, ["cards", "--json"])).output));
    const copied = present(
        rows.find((row) => row.title === "Plans" && row.id !== id),
        "the copy",
    ).id;

    // see the copy and the created card beside the source, and the template root alone
    expect({
        copy,
        saved: saved.code,
        created: created.code,
        live,
        templates,
    }).toEqual({
        copy: { code: 0, output: `“Plans” duplicated ${copied}\n`, error: "" },
        saved: 0,
        created: 0,
        live: ["Plans", "Plans", "Plans v2"],
        templates: ["Plan"],
    });
});

test("merge a duplicate card and restore it", async () => {
    // merge a card into another, taking its title
    const terminal = await open(boardHome);
    const kept = await create(terminal, "Lisbon");
    const duplicate = await create(terminal, "Lisbon trip");
    const titles = async () =>
        schema
            .array(schema.looseObject({ id: schema.string(), title: schema.string() }))
            .parse(JSON.parse((await line(terminal, ["cards", "--json"])).output))
            .map(({ id, title }) => `${title} ${id}`)
            .toSorted();
    const merged = await line(terminal, [
        "card",
        kept,
        "merge",
        "--duplicate",
        duplicate,
        "--take",
        "title",
    ]);
    const after = await titles();

    // restore the duplicate, which separates the two again
    const restored = await line(terminal, ["card", duplicate, "restore"]);
    const separated = await titles();

    // merge them again as a program reads it
    const printed = await line(terminal, [
        "card",
        kept,
        "merge",
        "--duplicate",
        duplicate,
        "--json",
    ]);
    const stays = Run.parse(JSON.parse(printed.output));

    expect({ merged, after, restored, separated, stays: stays.id }).toEqual({
        stays: kept,
        merged: { code: 0, output: `“Lisbon trip” merged ${kept}\n`, error: "" },
        after: [`Lisbon trip ${kept}`],
        restored: {
            code: 0,
            output: `“Lisbon trip” restored ${duplicate}\n`,
            error: "",
        },
        separated: [`Lisbon ${kept}`, `Lisbon trip ${duplicate}`],
    });
});

test("delete an attached file by its identifier", async () => {
    // attach a file to a card
    const terminal = await open(boardHome);
    const parent = await create(terminal, "Lisbon");
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-cli-file-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const notes = join(directory, "notes.txt");
    await files.writeTextFile(notes, "notes");
    const attached = await line(terminal, [
        "file",
        "create",
        "--parent",
        parent,
        "--content",
        notes,
        "--name",
        "notes.txt",
        "--json",
    ]);
    const id = Run.parse(JSON.parse(attached.output)).id;

    // delete the file by its identifier, listing the files before and after
    const listed = async () =>
        counted(JSON.parse((await line(terminal, ["files", "--parent", parent, "--json"])).output));
    const before = await listed();
    const deleted = await line(terminal, ["file", id, "delete", "--yes"]);
    const after = await listed();

    // see the delete find the file's parent
    expect({ before, deleted, after }).toEqual({
        before: 1,
        deleted: { code: 0, output: `“notes.txt” deleted ${id}\n`, error: "" },
        after: 0,
    });
});

test("quote a title in the next command", async () => {
    // edit a card of three words without a value
    const terminal = await open(boardHome);
    await create(terminal, "Plan the trip");
    const edited = await line(terminal, ["card", "Plan the trip", "edit"], true);

    expect(edited).toEqual({
        code: 2,
        output: "",
        error: [
            "  ✕  Nothing to change",
            "     Give a value, such as --title.",
            "  →  destack card 'Plan the trip' edit --help",
            "",
        ].join("\n"),
    });
});

test("tell a person what to correct", async () => {
    // create a card without a title
    const terminal = await open(boardHome);
    const created = await line(terminal, ["card", "create", "--title", ""], true);

    expect(created).toEqual({
        code: 1,
        output: "",
        error: "  ✕  Could not create card\n     Title: Enter a value.\n",
    });
});

test("tell a person why a list shows nothing", async () => {
    // list cards of a home without any, by a filter, by an unknown field, and an answer's empty list
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const person = async (...words: string[]) => {
        const size = { terminal: { columns: 80, rows: 24 } };
        const { code, output, error } = await terminal.run(["--space", "home", ...words], size);

        return [code, output, error];
    };
    expect({
        none: await person("cards"),
        filtered: await person("cards", "title:Plan"),
        unknown: await person("cards", "colour:red"),
        invitations: await person("user", "@me", "invitations"),
    }).toEqual({
        none: [0, "     No cards yet\n  →  destack card new\n", ""],
        filtered: [0, "     No cards match this filter\n", ""],
        unknown: [1, "", "  ✕  Filter “colour:red” is invalid: “unknown field colour” at 0\n"],
        invitations: [0, "     Nothing found\n", ""],
    });
});

test("read and write a card's property by its name", async () => {
    // install the customizable cards, and add a property to them
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    const add = ["archive:card", "new", "--title"];
    await line(terminal, [...add, "Plan"]);
    const remark = ["remark", "new", "--parent", "CARD-1", "--body", "Price it", "--json"];
    const { parent } = schema
        .looseObject({
            parent: schema.looseObject({ packageId: schema.string(), type: schema.string() }),
        })
        .parse(JSON.parse((await line(terminal, remark)).output));
    const cost = {
        of: { packageId: parent.packageId, type: parent.type },
        key: "pCost",
        name: "Cost",
        field: [{ builder: "number", arguments: [] }],
    };
    const added = await line(terminal, ["property", "new", "--input", JSON.stringify(cost)]);
    const listed = await line(terminal, ["properties", "--fields", "name"]);

    // create two cards with a value beside the one without
    await line(terminal, [...add, "Launch", "--property", "Cost=12"]);
    await line(terminal, [...add, "Review", "--property", "cost=30"]);

    // show one, filter by the value, and draw it as a column
    const shown = await line(terminal, ["archive:card", "CARD-2"]);
    const list = ["archive:cards", "--fields", "title,Cost"];
    const filtered = await line(terminal, [...list, "--property", "Cost=30"]);
    const compared = await line(terminal, [...list, "--where", "Cost < 20"]);
    const written = JSON.stringify({ properties: { Cost: { lt: 20 } } });
    const json = await line(terminal, [...list, "--where", written]);
    const others = await line(terminal, [...list, "--where", "cost != 12", "--sort", "number"]);
    const word = await line(terminal, ["archive:cards", "cost:12", "--fields", "title,Cost"]);
    const all = await line(terminal, [...list, "--sort", "number"]);
    const sorted = await line(terminal, [...list, "--sort=-cost"]);
    const refused = await line(terminal, [...add, "Bad", "--property", "Budget=1"]);

    // expect the property by its name everywhere
    expect({
        added: [added.code, added.error],
        listed: [listed.code, listed.output],
        shown: shown.output.split("\n").filter((each) => /cost|propert/iu.test(each)),
        filtered: filtered.output,
        all: all.output,
        sorted: [sorted.output, sorted.error],
        compared: compared.output,
        json: [json.output, json.error],
        others: [others.output, others.error],
        word: [word.output, word.error],
        refused: [refused.code, refused.error],
    }).toEqual({
        added: [0, ""],
        listed: [0, "Cost\n"],
        shown: ["Cost\t12"],
        sorted: ["Review\t30\nLaunch\t12\nPlan\t-\n", ""],
        compared: "Launch\t12\n",
        json: ["Launch\t12\n", ""],
        others: ["Plan\t-\nReview\t30\n", ""],
        word: ["Launch\t12\n", ""],
        filtered: "Review\t30\n",
        all: "Plan\t-\nLaunch\t12\nReview\t30\n",
        refused: [2, "error  property 'Budget' is invalid: must be one of 'Cost'\n"],
    });
});

test("pass object flags", async () => {
    // create spaces on the region's pool machine by its identifier, and on the owner's laptop by its name
    const terminal = await open();
    const { universe, owner } = terminal.computer.world;
    const pool = terminal.computer.machine.id;
    const { machines } = universe.universe.definition.platform;
    const { name: poolName } = single(machines.filter((declared) => declared.id === pool));
    const laptop = await universe.enroll(owner, owner.account, LAPTOP_ORIGIN);
    const createOn = (space: string, on: string) =>
        terminal.run([
            "space",
            "create",
            "--name",
            space,
            "--title",
            space,
            "--machine",
            on,
            "--json",
        ]);
    const byIdentifier = await createOn("notes", pool);
    const byName = await createOn("tasks", TestMachine.nameOf(laptop.id));
    const foreign = await createOn("chat", poolName);

    // place each created space on its machine, and refuse the platform account's name for the pool
    const placedOn = async (created: { readonly code: number; readonly output: string }) => {
        const { id } = Run.parse(JSON.parse(created.output));
        const placed = await universe.storage.database
            .snapshot()
            .read(placement.table)
            .findFirst({ where: { space: { id: schema.identifier("space").parse(id) } } });

        return [created.code, placed?.machine.id];
    };
    expect({
        byIdentifier: await placedOn(byIdentifier),
        byName: await placedOn(byName),
        foreign,
    }).toEqual({
        byIdentifier: [0, pool],
        byName: [0, laptop.id],
        foreign: {
            code: 1,
            output: "",
            error: refusal(
                "NOT_FOUND",
                "@destack/object OBJECT_NOT_FOUND",
                `machine '${poolName}' not found: pass an identifier or a title, as 'machines' lists them`,
            ),
        },
    });
});

test("list union flags", async () => {
    // read the flags of a bucket's open
    const terminal = await open();
    const help = await line(terminal, ["bucket", BUCKET, "open", "--help"]);

    // offer the fields of both modes, the write's metadata one flag per path
    expect(help).toEqual({
        code: 0,
        output: `     bucket ${BUCKET} open   Open

     --mode read|write
     --key text
     --range text
     --if-match text
     --customer-key text
     --size 12
     --http-metadata-content-type text
     --http-metadata-content-language text
     --http-metadata-content-disposition text
     --http-metadata-content-encoding text
     --http-metadata-cache-control text
     --http-metadata-cache-expiry 12
     --if-none-match *
     --input @file                              JSON input
     --wait                                     Wait until done
     --json                                     Print JSON
     --help                                     Show help
`,
        error: "",
    });
});
