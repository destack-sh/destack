import { MemoryNavigation } from "@destack/environment/browser";
import { onTestFinished } from "@destack/test";
import { FrameChannel } from "../frame/channel.ts";
import type { FrameDocument, FrameLocation } from "../frame/method.ts";
import type { FramePlacement } from "../frame/placement.ts";
import { Shell } from "../frame/shell.tsx";
import { ActionRegistry } from "../page/action.ts";
import { PageWindow } from "../page/window.ts";
import { SettingPreview } from "../setting/preview.ts";

/** Frame a view's shell at a path, recording the documents, locations and contents it sends. */
export async function frameShell(path: string) {
    // take the port the shell sends its parent, closing both ends after the test
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const connected = Promise.withResolvers<MessagePort>();
    const { parent } = window;
    const posting = parent.postMessage.bind(parent);
    onTestFinished(() => void (parent.postMessage = posting));
    parent.postMessage = (_message: unknown, _origin: unknown, transfer?: Transferable[]) => {
        const [port] = transfer ?? [];
        if (port instanceof MessagePort) {
            connected.resolve(port);
        }
    };
    const shell = new Shell(
        { kind: "frame", origin: "https://home.example.test", category: "main", panel: null },
        { root: "/main" },
        new ActionRegistry(),
        new SettingPreview(),
        new PageWindow(
            () => "expanded",
            () => 0,
        ),
        { navigation: new MemoryNavigation(`https://tasks.example.test/main${path}`) },
        closing.signal,
    );

    // answer as the shell, keeping each document the app describes
    const documents: FrameDocument[] = [];
    const locations: { location: FrameLocation; placement: FramePlacement }[] = [];
    const contents: (string | null)[] = [];
    const channel = new FrameChannel<"shell">(
        await connected.promise,
        {
            "transfer.send": () => undefined,
            "installation.add": () => ({ isAdded: false }),
            "navigation.navigate": ignore,
            "navigation.traverse": ignore,
            "navigation.update": ignore,
            "navigation.leave": ignore,
            "confirmation.request": ignore,
            "document.set": (described) => void documents.push(described),
            "object.open": ignore,
            "location.show": (asked) => void locations.push(asked),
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
            "toast.show": async () => ({ outcome: "dismissed" }),
            "toast.dismiss": ignore,
            "sync.set": ignore,
            "content.show": () => void contents.push(document.body.textContent),
            "failure.show": ignore,
            "actions.read": () => ({ actions: [], objects: [] }),
            "principals.read": () => ({ principals: [] }),
            "appearance.follow": () => undefined,
            "appearance.unfollow": () => undefined,
            "action.start": ignore,
            "frame.close": ignore,
            "action.prompt": () => null,
            "overlay.show": () => null,
            "overlay.set": ignore,
            "menu.input": ignore,
        },
        closing.signal,
    );

    return { shell, channel, documents, locations, contents };
}

/** Ignore a call of the shell the test does not follow. */
function ignore(): undefined {
    return undefined;
}
