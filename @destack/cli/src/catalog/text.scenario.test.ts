import { comment, reaction, TextSpan } from "@destack/object";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { HOME, TestWorld } from "@destack/machine/test";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { remark } from "@example/mention/object";
import { line, refusal, Run } from "../test/catalog.ts";
import { TestCli } from "../test/cli.ts";
import { mentionHome } from "../test/home.ts";

/** A page with blocks and looks Markdown has no writing for. */
const PAGE = `# Launch

<callout icon="rocket" color="blue">We ship on Friday</callout>

The hall is <span color="red">not booked</span>, so ask <u>Nora</u> before <date>2027-01-15</date>.

<columns>

<column>

- Bring chairs

</column>

<column>

- Bring tea

</column>

</columns>

<bookmark href="https://example.com/hall">https://example.com/hall</bookmark>

- [ ] Write the invitation
- [x] Ask for a price`;

/** The page after three replacements. */
const CHANGED = `# Launch

<callout icon="rocket" color="blue">We ship on Friday</callout>

The hall is <span color="green">booked</span>, so ask <u>Nora</u> before <date>2027-01-15</date>.

<columns>

<column>

- Bring chairs

</column>

<column>

- Bring coffee

</column>

</columns>

- [ ] Write the invitation
- [x] Ask for a price`;

/** A printed remark. */
const Remark = schema.looseObject({ id: schema.string(), body: schema.array(TextSpan) });

/** The page's bookmark. */
const BOOKMARK = '<bookmark href="https://example.com/hall">https://example.com/hall</bookmark>';

/** The words of a comment. */
const COMMENT = ["comment", "new", "--body", "Is this safe?", "--json"];

/** Write the options that replace a passage. */
function replaced(find: string, body: string): string[] {
    return ["--find", find, "--body", body];
}

/** Open the owner's home with a card to remark on. */
async function open(): Promise<TestCli> {
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.install("mention", "archive");
    await line(terminal, ["archive:card", "new", "--title", "Launch"]);

    return terminal;
}

/** Remark on the card, and read the remark's identifier. */
async function write(terminal: TestCli, body: string): Promise<string> {
    const words = ["remark", "new", "--parent", "CARD-1", "--body", body, "--json"];

    return Run.parse(JSON.parse((await line(terminal, words)).output)).id;
}

/** Read a remark's text as the command line prints it, below the remark's fields. */
async function read(terminal: TestCli, id: string): Promise<string> {
    const { output } = await line(terminal, ["remark", id]);
    const heading = "\nbody\n";

    return output.slice(output.indexOf(heading) + heading.length);
}

test("replace three passages of a page beside a comment", async () => {
    // write the page, then write what it prints as a second page
    const terminal = await open();
    const id = await write(terminal, PAGE);
    const printed = await read(terminal, id);
    const copy = await write(terminal, printed);

    // comment on a passage the changes leave
    const { body } = Remark.parse(
        JSON.parse((await line(terminal, ["remark", id, "--json"])).output),
    );
    const start = TextSpan.lines(body).indexOf("We ship on Friday");
    const run = `${id}.body`;
    const selection = {
        field: "body",
        anchor: { element: { run, offset: start }, side: "before" },
        head: { element: { run, offset: start + 16 }, side: "after" },
        kind: "text",
    };
    const given = JSON.stringify({ selection });
    const noted = await line(terminal, [...COMMENT, "--parent", id, "--input", given]);

    // replace three passages at once, one of them by nothing
    const changed = await line(terminal, [
        "remark",
        id,
        "splice",
        ...replaced("not booked", '<span color="green">booked</span>'),
        ...replaced("tea", "coffee"),
        ...replaced(BOOKMARK, ""),
    ]);
    const after = await read(terminal, id);

    // read the commented passage where the comment is now
    await using stack = new AsyncDisposableStack();
    const session = await terminal.device.session(terminal.login.id);
    const { home } = terminal.computer.world.owner;
    const objects = await terminal.device.open(
        session,
        { space: home, installation: "archive" },
        { remark, comment, reaction },
        stack,
    );
    const thread = await objects.comment.findFirst({});
    const passage = present(thread?.selection, "the comment's selection");
    const text = objects.$text(remark, id, "body");
    await text.ready;
    const rope = text.read();
    const commented = rope
        .read()
        .text()
        .slice(rope.offset(passage.anchor), rope.offset(passage.head));

    expect({
        printed,
        copied: await read(terminal, copy),
        noted: noted.error,
        changed: [changed.code, changed.output, changed.error],
        after,
        commented,
    }).toEqual({
        printed: `${PAGE}\n`,
        copied: `${PAGE}\n`,
        noted: "",
        changed: [0, `Edited  body of remark 'Remark' ${id}\nRemoved ${BOOKMARK}\n`, ""],
        after: `${CHANGED}\n`,
        commented: "We ship on Friday",
    });
});

test("replace a passage of a remark's text", async () => {
    // replace a bold passage by its plain words, then refuse one it does not have
    const terminal = await open();
    const id = await write(terminal, "Ship **it** now");
    const splice = ["remark", id, "splice", "--body"];
    await line(terminal, [...splice, "the *site*", "--find", "it"]);
    const refused = [
        await line(terminal, [...splice, "later", "--find", "tomorrow", "--json"]),
        await line(terminal, [...splice, "a", "--body", "b", "--find", "now", "--json"]),
    ];
    const found = await line(terminal, ["remark", id, "--json"]);

    expect([
        Remark.parse(JSON.parse(found.output)).body,
        refused.map(({ code, error }) => [code, error]),
    ]).toEqual([
        [
            { node: { type: "paragraph", value: null, depth: 0 } },
            { text: "Ship the " },
            { text: "site", marks: { italic: true } },
            { text: " now" },
        ],
        [
            [
                1,
                refusal(
                    "BAD_REQUEST",
                    "@destack/object TEXT_EDIT_INVALID",
                    "passage is invalid: not found",
                ),
            ],
            [
                1,
                refusal(
                    "BAD_REQUEST",
                    "@destack/object FLAG_INVALID",
                    "option '--find' is invalid: must be given once for each '--body'",
                ),
            ],
        ],
    ]);
});
