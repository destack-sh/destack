import { selection } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { ViewContext } from "../declare/context.ts";
import { useEnvironment, useView } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";
import { useClient, useQuery } from "./query.ts";

/** A history entry's selection, as the entry's app writes it and its panels read it. */
export interface SelectionState {
    /** The selected objects, in the order the person selected them. */
    readonly items: Accessor<readonly ObjectReference[]>;
    /** Select objects in the entry, replacing the selection. */
    readonly select: (items: readonly ObjectReference[]) => void;
}

/** Follow the selection of the entry the app shows: its own, or the focused tab's in a panel. */
export function useSelection(): SelectionState {
    // follow the entry the page shows, which a panel's shell sends as its tab's
    const { navigation } = useEnvironment();
    const [entry, setEntry] = createSignal(navigation.currentEntry.key, { ownedWrite: true });
    const listening = navigation.on((change) => setEntry(change.entry.key));
    onCleanup(() => listening[Symbol.dispose]());

    // follow the entry's selection through the person's scope, which keeps it on the page's device
    const view = useView();
    const client = useClient({ selection }, { scope: () => ViewContext.scope(view(), "user") });
    const found = useQuery(() =>
        client.selection.findMany({ where: { entry: entry() }, limit: 1 }),
    );
    const row = createMemo(() => found()[0]);

    // write the selection of the entry shown now
    const select = (items: readonly ObjectReference[]): void => {
        void client.selection.set({ entry: entry(), items: [...items] });
    };

    return { items: () => row()?.items ?? [], select };
}
