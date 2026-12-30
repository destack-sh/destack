import type { Navigation, NavigationChange, NavigationEntry } from "@destack/environment/browser";
import { isServer } from "@solidjs/web";
import {
    type Accessor,
    createContext,
    createSignal,
    onCleanup,
    onFlush,
    untrack,
    useContext,
} from "solid-js";

/** The history entry of a page, which its location, selection and panels follow together. */
export class PageEntry {
    /** The change to the entry the page shows, the one before until the next page loaded. */
    readonly shown: Accessor<NavigationChange>;
    /** The entry the history is at, also while its page loads. */
    readonly current: Accessor<NavigationEntry>;

    /** Follow a history until the page ends, or show the entry the server renders. */
    constructor(navigation: Navigation) {
        // show the entry the history is at
        const { currentEntry } = navigation;
        const [shown, setShown] = createSignal<NavigationChange>(
            { entry: currentEntry, type: "replace" },
            { ownedWrite: true },
        );
        const [current, setCurrent] = createSignal(currentEntry, { ownedWrite: true });
        this.shown = shown;
        this.current = current;

        // follow the history in the browser alone
        if (isServer) {
            return;
        }
        const following = navigation.on((change) => {
            const before = untrack(current);
            setCurrent(change.entry);

            // show new state of the same entry with it
            if (change.entry.key === before.key && change.entry.url === before.url) {
                setShown(change);
            }
            // show another entry in an update of its own, which waits for its page
            else {
                onFlush(() => setShown({ ...change, entry: navigation.currentEntry }));
            }
        });
        onCleanup(() => following[Symbol.dispose]());
    }
}

/** The history entry of the page, which every render provides. */
export const PageEntryContext = createContext<PageEntry>();

/** Read the history entry of the page. */
export function usePageEntry(): PageEntry {
    return useContext(PageEntryContext);
}
