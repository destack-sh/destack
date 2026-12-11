import { draft } from "@destack/object";
import { schema } from "@destack/schema";
import { useEnvironment, useView } from "../page/context.ts";
import { type Accessor, createSignal, onCleanup, untrack } from "../solid/reactive.ts";
import { makePageLeave } from "../location/leave.ts";
import { useClient, useQuery } from "./query.ts";

/**
 * How long a draft waits after the latest edit before it keeps it.
 *
 * A kept draft is a durable, synced write: once every 2 s of typing, 300 in 10 minutes.
 */
const KEEP_DELAY = 2000;

/** A draft as a form reads and keeps it. */
export interface DraftState {
    /** Read the kept edits, the latest not kept yet first, none without any. */
    readonly kept: () => unknown;
    /** Keep the next edits once the person pauses, none dropping the draft. */
    readonly keep: (edits: unknown) => void;
}

/** Keep edits under a key on all the person's devices, writing them once the person pauses. */
export function useDraft(key: Accessor<string>): DraftState {
    // follow the draft under the key in the person's own scope
    const view = useView();
    const installation = () => schema.identifier("installation").parse(view().installation);
    const client = useClient({ draft }, { scope: () => view().user.id });
    const found = useQuery(() =>
        client.draft.findMany({ where: { installation: installation(), key: key() }, limit: 1 }),
    );

    // hold the latest edits until the pause, then keep or drop them
    const { clock } = useEnvironment();
    const [pending, setPending] = createSignal<{ readonly edits: unknown } | undefined>(undefined, {
        ownedWrite: true,
    });
    let handle: number | undefined;
    let release: (() => void) | undefined;
    const write = () => {
        // take the held edits, none since the last write, letting the page leave again
        clock.clearTimeout(handle);
        release?.();
        release = undefined;
        const next = untrack(pending);
        if (next === undefined) {
            return;
        }
        setPending(undefined);

        // keep edits under the key, or drop the draft without any
        const row = next.edits === undefined ? found()[0] : undefined;
        if (next.edits !== undefined) {
            const value = schema.json().parse(next.edits);
            void client.draft.set({ installation: installation(), key: key(), value });
        } else if (row !== undefined) {
            void client.draft.delete({ id: row.id });
        }
    };
    onCleanup(write);

    return {
        kept: () => {
            const held = pending();

            return held === undefined ? found()[0]?.value : held.edits;
        },
        keep: (edits) => {
            // hold the edits, asking the person before the page leaves until they are written
            setPending({ edits });
            release ??= makePageLeave();
            clock.clearTimeout(handle);
            handle = clock.setTimeout(write, KEEP_DELAY);
        },
    };
}
