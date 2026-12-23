import { tabbablesIn } from "./focus.ts";

/** Move the focus between the rows a selector finds in an element, each at its first control. */
export function focusWalk(selector: string): (element: HTMLElement) => () => void {
    return (element) => {
        // remember the row the focus is in, whose removal would lose it
        let last: { readonly row: Element; readonly index: number } | undefined;
        const listening = new AbortController();
        const { signal } = listening;
        const rows = () => [...element.querySelectorAll(selector)];
        const rowOf = (target: EventTarget | null): typeof last => {
            // find the row around the target, by its place
            const listed = rows();
            const index = listed.findIndex((row) => target instanceof Node && row.contains(target));
            const row = listed[index];

            return row === undefined ? undefined : { row, index };
        };

        // step with the vertical arrows, and to the ends with Home and End
        const press = (event: KeyboardEvent) => {
            // leave a key with a modifier, one taken already, and one a field takes
            const { target, key } = event;
            const isModified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
            if (event.defaultPrevented || isModified || isTyping(target)) {
                return;
            }

            // step from the row the key is in
            const from = rowOf(target);
            const listed = rows();
            const next = from === undefined ? undefined : stepOf(key, from.index, listed.length);
            if (next !== undefined) {
                event.preventDefault();
                focus(listed[next]);
            }
        };

        // focus the row in the place of a removed one
        const changes = new MutationObserver(() => {
            const { activeElement, body } = element.ownerDocument;
            if (last !== undefined && !last.row.isConnected && activeElement === body) {
                const listed = rows();
                focus(listed[last.index] ?? listed.at(-1));
            }
        });
        element.addEventListener("focusin", ({ target }) => (last = rowOf(target)), { signal });
        element.addEventListener("keydown", press, { signal });
        changes.observe(element, { childList: true, subtree: true });

        return () => {
            listening.abort();
            changes.disconnect();
        };
    };
}

/** Focus the first control of a row, nothing without one. */
function focus(row: Element | undefined): void {
    if (row !== undefined) {
        tabbablesIn(row)[0]?.focus();
    }
}

/** Report whether a key types into a target, which takes the arrows itself. */
function isTyping(target: EventTarget | null): boolean {
    return (
        target instanceof Element && target.matches("input, textarea, select, [contenteditable]")
    );
}

/** Read the place a key moves to from an index, none for another key. */
function stepOf(key: string, index: number, size: number): number | undefined {
    // step within the ends
    if (key === "ArrowDown") {
        return Math.min(index + 1, size - 1);
    } else if (key === "ArrowUp") {
        return Math.max(index - 1, 0);
    }
    // go to an end
    else if (key === "Home") {
        return 0;
    } else if (key === "End") {
        return size - 1;
    }
    // leave every other key
    else {
        return undefined;
    }
}
