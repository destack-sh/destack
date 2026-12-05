import { expect, test } from "@destack/test";
import machinePackage from "@destack/machine/package";
import { TerminalFixture } from "../test/terminal.ts";

test("run a command line on the machine as in the terminal", async () => {
    // print who is signed in, in the terminal and on the machine behind its device
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" });
    const words = ["whoami", "--json"];
    const printed = await terminal.printed(words);
    const { loopback } = terminal.device;
    const { machine, device } = await loopback.read();
    const executed = await loopback.connect(machinePackage).computer.execute({
        deviceId: device,
        id: machine,
        words,
        directory: terminal.device.home,
        variables: { NO_COLOR: "1" },
    });

    // answer the code and output the terminal printed, a success there
    expect([printed.code, executed]).toEqual([
        0,
        { code: printed.code, output: printed.output, errors: printed.error },
    ]);
});
