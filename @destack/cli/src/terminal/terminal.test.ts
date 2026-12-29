import { argument, t } from "@destack/locale";
import { TerminalSize } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { decodeChunks, TestCli } from "../test/cli.ts";
import { Cell } from "./cell.ts";
import { Terminal } from "./terminal.ts";

/** Open a terminal over a process, a person's or a program's, with colour or without. */
function open(isTerminal: boolean, variables: Readonly<Record<string, string>> = {}): Terminal {
    const input = isTerminal ? { terminal: TerminalSize.VT100 } : {};
    const running = TestCli.process(variables, testHost(), input);

    return new Terminal(running, { timeZone: "UTC", locale: "en-US" });
}

/** The sentence of a published package. */
const PUBLISHED = { ...t`“${argument("name")}” published`, values: { name: "Notes" } };

/** Write a line of each mark, then the look of a value, its label and the next command. */
function drawn(terminal: Terminal): string[] {
    return [
        terminal.line("done", PUBLISHED, "2026.12.1"),
        terminal.line("running", "Building", "3 s"),
        terminal.line("waiting", "Publishing"),
        terminal.line("failed", "Could not build"),
        terminal.line("question", "Allow it?"),
        terminal.next("destack open"),
        terminal.values([
            ["name", "Ada"],
            ["space", "@ada"],
        ]),
    ];
}

test("write each line by one grammar", () => {
    // mark each sentence for a person without colour, and write the sentence for a program
    const person = open(true, { NO_COLOR: "1" });
    const program = open(false);
    expect({ person: drawn(person), program: drawn(program) }).toEqual({
        person: [
            "  ✓  “Notes” published   2026.12.1",
            "  ◐  Building   3 s",
            "  ○  Publishing",
            "  ✕  Could not build",
            "  ?  Allow it?",
            "  →  destack open",
            "     Name    Ada\n     Space   @ada",
        ],
        program: [
            "“Notes” published 2026.12.1",
            "Building 3 s",
            "Publishing",
            "Could not build",
            "Allow it?",
            "→ destack open",
            "name   Ada\nspace  @ada",
        ],
    });
});

test("set the subject bold and the detail dim", () => {
    // paint the mark by its state on a truecolor terminal
    const person = open(true, { COLORTERM: "truecolor" });
    expect(drawn(person)).toEqual([
        "  \x1b[38;2;48;164;108m✓\x1b[39m  \x1b[1mNotes\x1b[22m published   \x1b[2m2026.12.1\x1b[22m",
        "  \x1b[38;2;255;121;46m◐\x1b[39m  Building   \x1b[2m3 s\x1b[22m",
        "  ○  Publishing",
        "  \x1b[38;2;229;72;77m✕\x1b[39m  Could not build",
        "  ?  Allow it?",
        "\x1b[2m  →  destack open\x1b[22m",
        "     \x1b[2mName \x1b[22m   Ada\n     \x1b[2mSpace\x1b[22m   @ada",
    ]);
});

test("paint swatches by depth", () => {
    expect(
        [open(true, { COLORTERM: "truecolor" }), open(true)].map((terminal) =>
            terminal.swatch("red", "x"),
        ),
    ).toEqual(["\x1b[38;2;229;72;77mx\x1b[39m", "\x1b[38;5;167mx\x1b[39m"]);
});

test("read an empty NO_COLOR as unset", () => {
    const [empty, unset, set] = [{ NO_COLOR: "" }, {}, { NO_COLOR: "1" }].map((variables) =>
        open(true, variables).line("done", PUBLISHED),
    );

    expect([empty, set]).toEqual([unset, "  ✓  “Notes” published"]);
});

test("draw a table for a person and a program", () => {
    // align the numbers, sign the changes, and wrap a long value beside its action
    const terminal = open(true, { NO_COLOR: "1" });
    const changes = { added: 1200, changed: 3, deleted: 0 };
    const packing = "Tickets, Passports, Sunscreen, Swimsuits, Towels, Sandwiches";
    const rows = [
        { label: "tasks", cells: [Cell.number(212, terminal)] },
        { label: "pages", cells: [Cell.number(38, terminal)] },
        { label: "cards", cells: [Cell.changes(changes, terminal)] },
        { label: "shares", cells: [Cell.plain(packing), Cell.plain("share again")] },
        { label: "not encrypted", cells: [] },
    ] as const;
    expect({
        person: terminal.table(rows).split("\n"),
        program: open(false).table(rows).split("\n"),
        heading: terminal.heading("Work", "today 15:07", "48 MB"),
    }).toEqual({
        person: [
            "     tasks    212",
            "     pages     38",
            "     cards    +1,200  ~3",
            "     shares   Tickets, Passports, Sunscreen,      share again",
            "              Swimsuits, Towels, Sandwiches",
            "     not encrypted",
        ],
        program: [
            "tasks\t212",
            "pages\t38",
            "cards\t+1,200  ~3",
            `shares\t${packing}\tshare again`,
            "not encrypted",
        ],
        heading: "  Work   today 15:07   48 MB",
    });
});

test("paint the signs of a change", () => {
    // colour each sign alone
    const terminal = open(true, { COLORTERM: "truecolor" });
    const cell = Cell.changes({ added: 12, changed: 3, deleted: 2 }, terminal);
    const { tone } = terminal;
    expect(cell.paint(cell.text)).toBe(
        `${tone("done", "+")}12  ${tone("warning", "~")}3  ${tone("danger", "−")}2`,
    );
});

test("erase the lines a terminal wrapped", async () => {
    // redraw a line of 100 columns, which takes two on 80
    const running = TestCli.process({}, testHost(), { terminal: TerminalSize.VT100 });
    const live = new Terminal(running, { timeZone: "UTC", locale: "en-US" }).live(false);
    await live.show("a".repeat(100));
    await live.show("done");
    expect(decodeChunks(running.stdout.chunks)).toBe(`${"a".repeat(100)}\n\u001B[2F\u001B[Jdone\n`);
});
