import { presence, type PRESENCE_STATES, type TextSelection } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { useEnvironment } from "../page/context.ts";
import { type Accessor, createEffect, onCleanup } from "../solid/reactive.ts";
import { useClient } from "./query.ts";

/** How often a writer moves its presence at most, five times a second for a moving cursor. */
const MOVE_INTERVAL = 200;

/** Where a person is on an object, as the others on it see them. */
export interface Presence {
    /** What the person does. */
    readonly status: (typeof PRESENCE_STATES)[number];
    /** The person's selection in the object's text. */
    readonly selection?: TextSelection;
    /** The person's place outside text, such as a canvas cursor. */
    readonly location?: JsonValue;
}

/** Show the person on an object while the current scope lives, moving at most every interval. */
export function usePresence(object: Accessor<ObjectReference>, state: Accessor<Presence>): void {
    // write the presence in the object's scope
    const client = useClient({ presence }, { scope: () => object().scope });
    const { clock } = useEnvironment();
    let latest: { readonly object: ObjectReference; readonly state: Presence } | undefined;
    let handle: number | undefined;
    let shown: PromiseLike<{ readonly id: string }> | undefined;

    // send the latest presence, then wait an interval before the next
    const send = () => {
        // take the presence held since the last send
        handle = undefined;
        const next = latest;
        latest = undefined;

        // show it, and hold the next sends for an interval
        if (next !== undefined) {
            const { packageId, type, id } = next.object;
            shown = client.presence.set({ parent: { packageId, type, id }, ...next.state });
            handle = clock.setTimeout(send, MOVE_INTERVAL);
        }
    };

    // follow the object and state, sending at once outside an interval
    createEffect(
        () => ({ object: object(), state: state() }),
        (next) => {
            latest = next;
            if (handle === undefined) {
                send();
            }
        },
    );

    // leave the object with the scope
    onCleanup(() => {
        clock.clearTimeout(handle);
        void shown?.then((row) => client.presence.delete({ id: row.id }));
    });
}
