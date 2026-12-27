import { TerminalSize } from "@destack/environment";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { decodeChunks, TestCli } from "../test/cli.ts";
import { Animation } from "./animation.ts";
import { Terminal } from "./terminal.ts";

test("turn a sentence while work runs, and leave it still where asked", async () => {
    // redraw it at every tick, else draw it once and erase it
    const erase = "\u001B[1F\u001B[J";
    const moving = `  ◐  Building\n${erase}  ◐  Building\n${erase}`;
    expect({
        moving: await drawn({}),
        empty: await drawn({ ACCESSIBLE: "" }),
        still: await drawn({ ACCESSIBLE: "1" }),
    }).toEqual({
        moving,
        empty: moving,
        still: `  ◐  Building\n${erase}`,
    });
});

/** Read what a sentence writes during work of one tick, with a set of variables. */
async function drawn(variables: Readonly<Record<string, string>>): Promise<string> {
    // open a terminal on a simulated clock
    const clock = new SimulatedClock(0);
    const input = { terminal: TerminalSize.VT100 };
    const running = TestCli.process({ NO_COLOR: "1", ...variables }, testHost(), input);
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });

    // work for one tick
    const context = { terminal, environment: { clock } };
    await Animation.during("Building", false, context, async () => {
        clock.advance(125);
        await Promise.resolve();
    });

    return decodeChunks(running.stdout.chunks);
}
