import type { Scenario } from "@destack/scenario";
import { mentionHome, boardHome } from "../test/home.ts";
import { TerminalSize } from "@destack/environment";
import { join } from "node:path";
import { card } from "@example/board/object";
import { DEFAULT_PAGE_LIMIT, PART_BYTES } from "@destack/object";
import { placement } from "@destack/account/object";
import { InstallationId } from "@destack/access";
import { TestMachine } from "@destack/universe/test";
import { present, nth, schema } from "@destack/schema";
import { expect, onTestFinished, single, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { jsonLines, TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import * as scenarios from "@destack/machine/scenario";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";

/** A bucket identifier for reading its methods' help. */
const BUCKET = "bucket-01996ab0-0000-7000-8000-000000000001";

/** The origin of the owner's laptop, which a test enrolls in the owner's account. */
const LAPTOP_ORIGIN = "https://laptop.test";

/** A printed object's identifier. */
const Run = schema.looseObject({ id: schema.string() });

/** Open the owner's home, with fixtures its template installed. */
async function open(from: Scenario = scenarios.home): Promise<TestCli> {
    const world = await TestWorld.open(from, { localObjects: DESKTOP_OBJECTS });

    return await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
}

/** Run a command line in the home, returning what it printed. */
function line(terminal: TestCli, words: readonly string[], isTerminal = false) {
    return terminal.run(
        ["--space", "home", ...words],
        isTerminal ? { terminal: TerminalSize.VT100 } : {},
    );
}

/** Read the words of the undo a command names on a terminal. */
function undoOf({ output }: { readonly output: string }): string[] {
    return (/destack (.+)/u.exec(output)?.[1] ?? "").trim().split(" ");
}

/** Create a card of a title through the command line, returning its identifier. */
async function create(terminal: TestCli, title: string): Promise<string> {
    const created = await line(terminal, ["card", "create", "--title", title, "--json"]);

    return Run.parse(JSON.parse(created.output)).id;
}

/** Count the printed objects in a JSON array. */
function counted(rows: unknown): number {
    return schema.array(Run).parse(rows).length;
}

/** Write the JSON line a failure prints on standard error. */
function failure(code: string, message: string): string {
    return `${JSON.stringify({ error: { code, message, causes: [] } })}\n`;
}

/** Write the JSON error of a refusal with its engine reason. */
function refusal(code: string, reason: string, message: string): string {
    return `${JSON.stringify({ error: { code, reason, message, causes: [] } })}\n`;
}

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
    const pluralNew = await line(terminal, ["cards", "new", "--title", "Plans", "--json"]);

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
        journeys: root.output.split("\n").slice(0, 14),
        card: (await line(terminal, ["card", "--help"])).output,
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
            "BAD_REQUEST",
            `unknown command destack card ${made.id} updat: did you mean destack card ${made.id} update?`,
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
        // list the commands by journey, a line each, then the presentable nouns by app
        journeys: [
            `Destack ${import.meta.destack.package.version}: destack <nouns> to list, destack <noun> <id> [method] to get and call`,
            "",
            "Usage: destack <command>",
            "",
            "  you            login  logout  whoami  status  mcp  self  completion",
            "  spaces         switch  search  batch",
            "  apps           installations  open",
            "  share          invitations",
            "  build          new  add  remove  upgrade  dev  check  fix  test  build",
            "                 publish  git",
            "  settings       setting",
            "  forge          repositories  packages",
            "  notification   notices  reminders",
            "  observability  issues  alerts  logs  spans  metrics  visits  actions",
        ],
        card: `Get, create and change cards (work)

Usage: destack card <command>

  create-template     New template
  new                 New card
  new-ideas           New Ideas Card
  <id>                Show one of the cards
  <id> can            Check a permission
  <id> download       Download a file
  <id> update         Edit
  <id> pin            Pin
  <id> copy           Duplicate
  <id> delete         Delete
  <id> restore        Restore
  <id> purge          Delete forever
  <id> merge          Merge
  <id> unmerge        Separate
  <id> save-template  Save as template
  <id> repeat         Repeat
  <id> revert         Revert
  <id> series         Read series
  <id> detach         Detach
  <id> attach         Attach
  <id> undo           Undo
  <id> retitle-ideas  Retitle to Ideas
  <id> delete-file    Delete file
  <id> invite         Invite
  <id> share          Share
  <id> unshare        Unshare

  -h, --help              Show help
`,
        create: `New card

Usage: destack card create

  -h, --help               Show help
      --json               Print JSON
      --template <key|id>  Template
      --title <string>     The title
      --cover <path>       The cover, from a file, null for none
      --input <json>       The method's input as a JSON object, - for stdin, @path for a file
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
        copy: { code: 0, output: `Copied  card 'Plans' ${copied}\n`, error: "" },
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
        merged: { code: 0, output: `Done  “Lisbon trip” merged ${kept}\n`, error: "" },
        after: [`Lisbon trip ${kept}`],
        restored: {
            code: 0,
            output: `Restored  card 'Lisbon trip' ${duplicate}\n`,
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
        deleted: { code: 0, output: `Deleted  file 'notes.txt' ${id}\n`, error: "" },
        after: 0,
    });
});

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

    // refuse a batch whole for one wrong call
    const wrong = [calls[0], { object: "remark", method: "create", input: { body: "Lost" } }];
    const refused = await line(terminal, ["batch", "--input", JSON.stringify(wrong)]);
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

    // name no undo for a creation that has no delete
    const more = { object: "archive:card", method: "create", input: { title: "Extra" } };
    const lasting = await line(terminal, ["batch", "--input", JSON.stringify(more)], true);
    expect({
        batch: [batch.code, batch.error],
        created,
        refused: [refused.code, refused.error],
        cards: cards.output,
        changed,
        batched: [costs, reverted.code, reverted.error],
        lasting: [lasting.code, lasting.output.includes(" undo --request ")],
        undone: [undone.code, undone.error],
        restored: await read(),
    }).toEqual({
        batch: [0, ""],
        created: "Price it",
        refused: [
            1,
            "error  BAD_REQUEST: calls[1]: invalid input: parent: invalid input: expected object, received undefined\n",
        ],
        cards: "Launch\n",
        changed: "Ship it",
        batched: ["Costs", 0, ""],
        lasting: [0, false],
        undone: [0, ""],
        restored: "Price it",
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
    const refused = await line(terminal, [...add, "Bad", "--property", "Budget=1"]);

    // expect the property by its name everywhere
    expect({
        added: [added.code, added.error],
        listed: [listed.code, listed.output],
        shown: shown.output.split("\n").filter((each) => /cost|propert/iu.test(each)),
        filtered: filtered.output,
        all: all.output,
        compared: compared.output,
        json: [json.output, json.error],
        others: [others.output, others.error],
        word: [word.output, word.error],
        refused: [refused.code, refused.error],
    }).toEqual({
        added: [0, ""],
        listed: [0, "Cost\n"],
        shown: ["Cost\t12"],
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
        output: `Open

Usage: destack bucket ${BUCKET} open

  -h, --help                              Show help
      --json                              Print JSON
      --mode <read|write>                 The mode: read, write
      --key <string>                      The key
      --range <string>                    The range
      --if-match <string>                 The if match
      --customer-key <string>             The customer key
      --size <integer>                    The size
      --http-metadata-content-type <string>
                                          The http metadata content type
      --http-metadata-content-language <string>
                                          The http metadata content language
      --http-metadata-content-disposition <string>
                                          The http metadata content disposition
      --http-metadata-content-encoding <string>
                                          The http metadata content encoding
      --http-metadata-cache-control <string>
                                          The http metadata cache control
      --http-metadata-cache-expiry <integer>
                                          The http metadata cache expiry
      --if-none-match <*>                 The if none match: *
      --input <json>                      The method's input as a JSON object, - for stdin, @path for a file
      --wait                              Wait until it is current, showing what it waits on
`,
        error: "",
    });
});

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

    // lose the computer, reach it again, and quit
    const { network } = terminal.computer.world.simulation;
    network.isolate(terminal.computer.node);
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
