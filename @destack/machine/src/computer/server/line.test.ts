import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { CommandLineEvents } from "./line.ts";

/** An output event of a mebibyte, which fills the queue of events alone. */
const LARGE = { kind: "output", stream: "stdout", text: "x".repeat(1 << 20) } as const;

test("hold writers while the client lags, and refuse them once it left", async () => {
    // fill the queue past its bytes, and wait for the client
    let isCancelled = false;
    const events = new CommandLineEvents(() => {
        isCancelled = true;
    });
    events.send(LARGE);
    let isReady = false;
    const ready = events.ready().then(() => {
        isReady = true;
    });
    await testHost().clock.sleep(0);
    const isHeld = !isReady;

    // read the queued line, which lets the writer go on
    const reader = events.readable.getReader();
    await reader.read();
    await ready;

    // fill it again, then leave, which refuses the waiting writer and ignores later events
    events.send(LARGE);
    const refused = refusal(events.ready());
    await reader.cancel();
    events.send({ kind: "exit", code: 0 });
    events.close();
    expect({ isHeld, isReady, isCancelled, refused: await refused }).toEqual({
        isHeld: true,
        isReady: true,
        isCancelled: true,
        refused: [
            "INTERNAL_SERVER_ERROR",
            "COMMAND_BROKEN",
            "command line is broken: its client left",
        ],
    });
});
