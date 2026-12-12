import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { MachineProcess } from "./process.ts";

/** A machine program that publishes its endpoint and stays up. */
const READY = join(import.meta.dirname, "test/ready.ts");

/** A machine program that exits before it serves. */
const EXIT = join(import.meta.dirname, "test/exit.ts");

/** How long a test machine may take to start, in milliseconds. */
const START_MILLISECONDS = 5000;

test("start on the ready socket", async () => {
    // start a machine that publishes its endpoint, and one that exits at once
    const environment = testHost();
    const { files, process } = environment;
    const started = await files.makeTemporaryDirectory("process-");
    const exited = await files.makeTemporaryDirectory("process-");
    const machine = new MachineProcess(started, environment);
    const signal = environment.clock.timeout(START_MILLISECONDS);
    await machine.start(signal, READY, process.executable, false);
    const refused = await refusal(
        new MachineProcess(exited, environment).start(signal, EXIT, process.executable, false),
    );

    // ask the started machine's readiness: down with its reason, then ready
    const deadline = environment.clock.now();
    const readiness = [
        await machine.loopback.probe(deadline),
        await machine.loopback.probe(deadline),
    ];

    // leave no ready socket behind, and report the exit with the machine's log
    expect({
        readiness,
        sockets: [
            await files.exists(join(started, "ready.sock")),
            await files.exists(join(exited, "ready.sock")),
        ],
        refused,
    }).toEqual({
        readiness: [
            { status: "down", reason: "space space-1 failed" },
            { status: "up", reason: "ok" },
        ],
        sockets: [false, false],
        refused: [
            "INTERNAL_SERVER_ERROR",
            "START_BROKEN",
            `machine exited while starting: its log '${join(exited, "machine.log")}' ends with ''`,
        ],
    });

    await files.remove(started, { recursive: true });
    await files.remove(exited, { recursive: true });
});
