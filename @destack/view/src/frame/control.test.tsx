import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { expect, onTestFinished, test } from "@destack/test";
import { flush } from "../solid/reactive.ts";
import { defineStatus } from "../status/status.ts";
import { FrameChannel } from "./channel.ts";
import { FrameControl } from "./control.ts";
import { FRAME_VERSION } from "./method.ts";

/** The status the framed app shows. */
const cursor = defineStatus({ name: "cursor", title: t`Cursor`, priority: 100 });

/** Frame an app, and follow it with a control until the test ends. */
function frameApp() {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const closing = new AbortController();
    onTestFinished(() => {
        closing.abort();
        frame.remove();
    });
    const control = new FrameControl();
    control.attach(frame, closing.signal);

    return { frame, control, closing };
}

/** Open an app's channel to Home as the given window sends it, returning the app's side. */
function connect(source: Window | null, signal: AbortSignal): FrameChannel<"app"> {
    const { port1, port2 } = new MessageChannel();
    const data = { destack: "frame.connect", version: FRAME_VERSION };
    window.dispatchEvent(new MessageEvent("message", { data, source, ports: [port2] }));

    return new FrameChannel(port1, { "action.run": () => null }, signal);
}

test("follow the statuses and sync of a frame's own app", async () => {
    // open a channel from the frame's window, and one from another window
    const { frame, control, closing } = frameApp();
    const app = connect(frame.contentWindow, closing.signal);
    const other = connect(window, closing.signal);

    // show and set from both
    const item = {
        status: DeclarationReference.of(cursor),
        title: "Cursor",
        priority: 100,
        content: { text: "Ln 4" },
    };
    app.notify("status.show", item);
    app.notify("sync.set", { connection: "offline", waiting: 2 });
    other.notify("sync.set", { connection: "online", waiting: 0 });

    // keep only the frame's own app's, once its messages cross
    await expect
        .poll(() => {
            flush();

            return { items: control.statuses.items(), sync: control.sync() };
        })
        .toEqual({ items: [item], sync: { connection: "offline", waiting: 2 } });
});

test("refuse to act before the app opens a channel", async () => {
    const { control } = frameApp();

    await expect(control.act(DeclarationReference.of(cursor))).rejects.toThrow(
        new TypeError("frame is invalid: its app opened no channel yet"),
    );
});
