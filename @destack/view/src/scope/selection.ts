import { selection } from "@destack/object";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { Frame } from "../frame/frame.ts";
import { useShell } from "../frame/shell.tsx";
import { ViewContext } from "../declare/context.ts";
import { useView } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";
import { useClient, useQuery } from "./query.ts";

/** A tab's selection, as the tab writes it and its panels read it. */
export interface SelectionState {
    /** The selected objects, in the order the person selected them. */
    readonly items: Accessor<readonly ObjectReference[]>;
    /** Select objects in the tab, replacing the selection. */
    readonly select: (items: readonly ObjectReference[]) => void;
}

/** Follow the selection of the tab the app shows: its own, or the focused tab's in a panel. */
export function useSelection(): SelectionState {
    // read the tab from the shell, else the page as its only tab
    const shell = useShell();
    const tab = () => (shell === null ? Frame.page : shell.tab());
    const tabs = () => {
        const key = tab();

        return key === undefined ? [] : [key];
    };

    // follow the tab's selection through the person's scope, which keeps it on the page's device
    const view = useView();
    const client = useClient({ selection }, { scope: () => ViewContext.scope(view(), "user") });
    const found = useQuery(() =>
        client.selection.findMany({ where: { tab: { in: tabs() } }, limit: 1 }),
    );
    const row = createMemo(() => found()[0]);

    // write the selection of the tab the shell named with its first entry
    let isSelecting = false;
    const select = (items: readonly ObjectReference[]): void => {
        const key = present(tab(), "the tab of a selection, named by the shell's first entry");
        isSelecting = items.length > 0;
        void client.selection.set({ tab: key, items: [...items] });
    };

    // clear what it selected once its owner goes
    onCleanup(() => {
        if (isSelecting) {
            select([]);
        }
    });

    return { items: () => row()?.items ?? [], select };
}
