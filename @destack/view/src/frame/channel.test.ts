import { DeclarationReference } from "@destack/package/declare";
import { expect, onTestFinished, test } from "@destack/test";
import { FrameChannel } from "./channel.ts";
import type { FrameSync } from "./method.ts";

/** The action Home asks the app to run. */
const GO_TO_LINE = DeclarationReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    name: "goToLine",
});

/** Open both sides of a channel on a port pair, closing them after the test. */
function openPair(run: (action: DeclarationReference) => void) {
    const { port1, port2 } = new MessageChannel();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const synced: FrameSync[] = [];
    const home = new FrameChannel<"home">(
        port1,
        {
            "status.show": () => undefined,
            "status.hide": () => undefined,
            "sync.set": (sync) => void synced.push(sync),
        },
        closing.signal,
    );
    const app = new FrameChannel<"app">(
        port2,
        {
            "action.run": ({ action }) => {
                run(action);

                return null;
            },
        },
        closing.signal,
    );

    return { home, app, synced, closing };
}

test("notify and request across a frame's channel", async () => {
    // set the sync from the app, then run an action from Home
    const ran: DeclarationReference[] = [];
    const { home, app, synced } = openPair((action) => void ran.push(action));
    app.notify("sync.set", { connection: "offline", waiting: 2 });
    const answer = await home.request("action.run", { action: GO_TO_LINE });

    expect({ answer, ran, synced }).toEqual({
        answer: null,
        ran: [GO_TO_LINE],
        synced: [{ connection: "offline", waiting: 2 }],
    });
});

test("fail a request as its handler fails, and as the channel closes", async () => {
    // fail the handler, then close the channel before an answer
    const { home, closing } = openPair(() => {
        throw new TypeError("action 'goToLine' is missing");
    });
    const failed = await home.request("action.run", { action: GO_TO_LINE }).catch(String);
    const pending = home.request("action.run", { action: GO_TO_LINE }).catch(String);
    closing.abort();

    expect({ failed, closed: await pending }).toEqual({
        failed: "Error: action 'goToLine' is missing",
        closed: "Error: request 'action.run' failed: frame closed",
    });
});

test("refuse a notification sent as a request, and a request sent as a notification", () => {
    const { home, app } = openPair(() => undefined);

    // notify expects a method without an answer, and request one with an answer
    expect(() => app.request("sync.set", { connection: "online", waiting: 0 })).toThrow(
        new TypeError("method 'sync.set' is invalid: it does not answer, so notify it"),
    );
    expect(() => home.notify("action.run", { action: GO_TO_LINE })).toThrow(
        new TypeError("method 'action.run' is invalid: it answers, so request it"),
    );
});
