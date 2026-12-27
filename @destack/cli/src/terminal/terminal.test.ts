import { argument, t } from "@destack/locale";
import { TerminalSize } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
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
    const line = (variables: Readonly<Record<string, string>>) =>
        open(true, variables).line("done", PUBLISHED);

    expect(line({ NO_COLOR: "" })).toBe(line({}));
    expect(line({ NO_COLOR: "1" })).toBe("  ✓  “Notes” published");
});
