import { Failure } from "@destack/error";
import { ObjectConnectionState, ObjectError } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { FrameChannel } from "./channel.ts";
import type { FrameSync } from "./method.ts";

/** A refused mutation the shell dismisses. */
const REFUSED = "01996ab0-0000-7000-8000-00000000000a";
/** The outbox of the frame's device. */
const OUTBOX = "01996ab0-0000-7000-8000-00000000000b";

/** The state of replicas that lost their network. */
const OFFLINE = ObjectConnectionState.offline(new Error("connection is unavailable"));

/** The action the shell asks the app to run. */
const GO_TO_LINE = DeclarationReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    name: "goToLine",
});

/** Ignore a call the test does not follow. */
function ignore(): undefined {
    return undefined;
}

/** Open both sides of a channel on a port pair, closing them after the test. */
function openPair(run: (action: DeclarationReference) => void) {
    const dismissed: string[] = [];
    const { port1, port2 } = new MessageChannel();
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const synced: FrameSync[] = [];
    const shell = new FrameChannel<"shell">(
        port1,
        {
            "transfer.send": () => undefined,
            "installation.add": () => ({ isAdded: false }),
            "navigation.navigate": ignore,
            "navigation.traverse": ignore,
            "navigation.update": ignore,
            "navigation.leave": ignore,
            "confirmation.request": ignore,
            "document.set": ignore,
            "object.open": ignore,
            "location.show": ignore,
            "actions.set": ignore,
            "action.follow": ignore,
            "action.unfollow": ignore,
            "action.set": ignore,
            "action.preview": ignore,
            "action.run": () => null,
            "focus.leave": ignore,
            "keys.forward": ignore,
            "keys.escape": ignore,
            "cover.set": ignore,
            "size.set": ignore,
            "status.show": ignore,
            "status.hide": ignore,
            "toast.show": async () => ({ outcome: "dismissed" as const }),
            "toast.dismiss": ignore,
            "sync.set": (sync) => void synced.push(sync),
            "content.show": ignore,
            "failure.show": ignore,
            "action.prompt": () => null,
            "actions.read": () => ({ actions: [], objects: [] }),
            "principals.read": () => ({ principals: [] }),
            "appearance.follow": () => undefined,
            "appearance.unfollow": () => undefined,
            "action.start": ignore,
            "frame.close": ignore,
            "overlay.show": () => null,
            "overlay.set": ignore,
            "menu.input": ignore,
        },
        closing.signal,
    );
    const frame = new FrameChannel<"frame">(
        port2,
        {
            "installation.set": ignore,
            "badges.set": ignore,
            "appearance.set": ignore,
            "appearance.fail": ignore,
            "keybindings.forward": ignore,
            "setting.preview": ignore,
            "window.set": ignore,
            "navigation.entry": ignore,
            "confirmation.return": ignore,
            "action.follow": ignore,
            "action.unfollow": ignore,
            "action.set": ignore,
            "action.preview": ignore,
            "action.run": ({ action }) => {
                run(action);

                return null;
            },
            "action.prompt": () => null,
            "focus.enter": ignore,
            "focus.type": ignore,
            "menu.follow": ignore,
            "menu.run": ignore,
            "menu.preview": ignore,
            "menu.create": () => null,
            "menu.command": () => "",
            "lifecycle.set": ignore,
            "header.set": ignore,
            "sync.retry": () => null,
            "sync.dismiss": ({ id }) => {
                dismissed.push(id);

                return null;
            },
        },
        closing.signal,
    );

    return { shell, frame, synced, dismissed, closing };
}

test("notify and request across a frame's channel", async () => {
    // set the sync from the app, then run an action and dismiss a refusal from the shell
    const ran: DeclarationReference[] = [];
    const { shell, frame, synced, dismissed } = openPair((action) => void ran.push(action));
    frame.notify("sync.set", {
        connection: OFFLINE,
        pull: { failing: {} },
        push: { waiting: { [OUTBOX]: 1 }, refusals: [], failing: null },
    });
    const answer = await shell.request("action.run", { action: GO_TO_LINE, input: {} });
    const dismissal = await shell.request("sync.dismiss", { id: REFUSED });

    expect({ answer, ran, synced, dismissal, dismissed }).toEqual({
        answer: null,
        ran: [GO_TO_LINE],
        synced: [
            {
                connection: OFFLINE,
                pull: { failing: {} },
                push: { waiting: { [OUTBOX]: 1 }, refusals: [], failing: null },
            },
        ],
        dismissal: null,
        dismissed: [REFUSED],
    });
});

test("fail a request as its handler fails, and as the channel closes", async () => {
    // refuse the action, fail it unexpectedly, then close the channel before an answer
    const refusal = ObjectError.of("BUILD_CONFLICT", "cannot lead device: a later page runs");
    const failures = [refusal, new TypeError("action 'goToLine' is missing")];
    const { shell, closing } = openPair(() => {
        const failure = failures.shift();
        if (failure !== undefined) {
            throw failure;
        }
    });
    const reported = vi.spyOn(globalThis, "reportError").mockReturnValue();
    onTestFinished(() => reported.mockRestore());
    const run = async () =>
        await shell
            .request("action.run", { action: GO_TO_LINE, input: {} })
            .catch((error: unknown) => Failure.of(error));
    const refused = await run();
    const failed = await run();
    const pending = shell.request("action.run", { action: GO_TO_LINE, input: {} }).catch(String);
    closing.abort();

    expect({
        refused,
        failed,
        reported: reported.mock.calls.map(([error]) => String(error)),
        closed: await pending,
    }).toEqual({
        refused: Failure.of(refusal),
        failed: Failure.http("INTERNAL_SERVER_ERROR", "internal server error"),
        reported: ["TypeError: action 'goToLine' is missing"],
        closed: "Error: request 'action.run' failed: frame closed",
    });
});

test("refuse a notification sent as a request, and a request sent as a notification", () => {
    const { shell, frame } = openPair(() => undefined);

    // notify expects a method without an answer, and request one with an answer
    expect(() =>
        frame.request("sync.set", {
            connection: ObjectConnectionState.online,
            pull: { failing: {} },
            push: { waiting: {}, refusals: [], failing: null },
        }),
    ).toThrow(new TypeError("method 'sync.set' is invalid: it does not answer, so notify it"));
    expect(() => shell.notify("action.run", { action: GO_TO_LINE, input: {} })).toThrow(
        new TypeError("method 'action.run' is invalid: it answers, so request it"),
    );
});
