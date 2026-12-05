import { expect, test } from "@destack/test";
import { TerminalFixture } from "../test/terminal.ts";

test("print a command line's output from the machine as in the terminal", async () => {
    // print who is signed in, on a pipe and on a terminal, here and through the machine
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" });
    const piped = ["whoami", "--json"];
    const shown = { terminal: { columns: 80, rows: 24 } };

    // print the same bytes and code both ways, a success here
    const printed = [await terminal.printed(piped), await terminal.printed(["whoami"], shown)];
    expect([
        printed.map((each) => each.code),
        [await terminal.sent(piped), await terminal.sent(["whoami"], shown)],
    ]).toEqual([[0, 0], printed]);
});
