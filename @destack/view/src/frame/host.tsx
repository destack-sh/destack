import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { useActions } from "../page/action.ts";
import { useSync } from "../scope/sync.ts";
import type { JSX } from "../solid/component.ts";
import { useContext } from "../solid/context.ts";
import { createEffect, onCleanup } from "../solid/reactive.ts";
import { StatusContext, type StatusItem } from "../status/status.ts";
import { FrameChannel } from "./channel.ts";

/** Open a framed app's channel to Home, telling it the app's statuses and sync. */
export function FrameHost(properties: {
    /** The origin of Home, which frames the app. */
    readonly origin: string;
}): JSX.Element {
    // read the app's statuses, sync and actions
    const registry = useContext(StatusContext);
    if (registry === null) {
        throw new TypeError("a frame's host needs a mounted view around it");
    }
    const sync = useSync();
    const actions = useActions();

    // open the channel until the host goes, starting Home's requests as a person does
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const channel = FrameChannel.open(
        properties.origin,
        {
            "action.run": ({ action }) => {
                // refuse an action the app does not handle
                const found = actions.find(action);
                if (found === undefined) {
                    const key = DeclarationReference.key(action);
                    throw new TypeError(`action '${key}' is missing`);
                }

                // start it, the app telling the person where it fails
                actions.start(found, null);

                return null;
            },
        },
        closing.signal,
    );

    // show each changed status and hide each gone one
    let shown = new Map<DeclarationKey, StatusItem>();
    createEffect(
        () => registry.items(),
        (items) => {
            // key the items, then send each changed one and hide each gone one
            const next = new Map(
                items.map((item) => [DeclarationReference.key(item.status), item]),
            );
            for (const [key, item] of next) {
                if (shown.get(key) !== item) {
                    channel.notify("status.show", item);
                }
            }
            for (const [key, item] of shown) {
                if (!next.has(key)) {
                    channel.notify("status.hide", { status: item.status });
                }
            }
            shown = next;
        },
    );

    // set each change of the sync
    createEffect(
        () => ({ connection: sync.connection(), waiting: sync.waiting() }),
        (state) => channel.notify("sync.set", state),
    );

    return null;
}
