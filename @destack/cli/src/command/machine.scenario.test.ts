import { expect, test } from "@destack/test";
import { TerminalFixture } from "../test/terminal.ts";

test("run a command line on the machine as in the terminal", async () => {
    // print who is signed in, in the terminal and on the machine behind its device
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" });
    const words = ["whoami", "--json"];
    const printed = await terminal.printed(words);
    const written = { stdout: "", stderr: "" };
    const code = await terminal.device.loopback.command(
        { words, directory: terminal.device.home, variables: { NO_COLOR: "1" } },
        async (event) => {
            written[event.stream] += event.text;
        },
    );

    // stream the code and output the terminal printed, a success there
    expect([printed.code, { code, output: written.stdout, error: written.stderr }]).toEqual([
        0,
        printed,
    ]);
});
