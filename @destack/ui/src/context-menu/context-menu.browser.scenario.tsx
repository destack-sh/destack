import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import type { JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuTrigger,
} from "./context-menu.tsx";

/** The style of a list as large as the window. */
const styles = style.create({
    list: { inlineSize: "100vw", blockSize: "100dvh" },
});

/** Render a list with a menu. */
function Groceries(): JSX.Element {
    return (
        <ContextMenu>
            <ContextMenuTrigger xstyle={styles.list}>Groceries</ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem>Open</ContextMenuItem>
                <ContextMenuItem>Delete</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** The list a person right clicks. */
const LIST = { css: "[data-slot=context-menu-trigger]" };

/** The menu while it shows. */
const MENU = { css: "[role=menu]:popover-open" };

/** The menu's first item with the focus. */
const FIRST = { css: "[role=menuitem]:first-of-type:focus" };

/** Open the menu at a point, then at the window's corner. */
export const contextMenuCorner = defineScenario({
    of: ContextMenu,
    interaction: viewInteraction,
    name: "corner",
    layout: "fullscreen",
    render: () => <Groceries />,
    when: [
        {
            click: LIST,
            button: "secondary",
            position: { x: 20, y: 20 },
            then: [
                { style: "left", of: MENU, is: "20px" },
                { style: "top", of: MENU, is: "20px" },
                { count: FIRST, is: 1 },
            ],
        },
        { press: "ArrowDown", then: [{ count: FIRST, is: 0 }] },

        // open it above and before the pointer
        {
            click: LIST,
            button: "secondary",
            position: { x: 1270, y: 790 },
            then: [
                { style: "left", of: MENU, is: "1014px" },
                { style: "top", of: MENU, is: "724px" },
                { count: FIRST, is: 1 },
            ],
        },
    ],
});

/** Close the menu by Escape right after the click that opened it. */
export const contextMenuEscape = defineScenario({
    of: ContextMenu,
    interaction: viewInteraction,
    name: "escape",
    from: contextMenuCorner,
    when: [{ press: "Escape", then: [{ count: MENU, is: 0 }] }],
});

/** Keep the menu a finger opened as the finger lifts, then close it by a tap outside. */
export const contextMenuFinger = defineScenario({
    of: ContextMenu,
    interaction: viewInteraction,
    name: "finger",
    layout: "fullscreen",
    globals: { device: "tablet" },
    render: () => <Groceries />,
    when: [
        { pointerMove: LIST, position: { x: 20, y: 20 } },
        { pointerDown: {} },
        { wait: 600, then: [{ count: MENU, is: 1 }] },
        { pointerUp: {}, then: [{ count: MENU, is: 1 }] },
        { wait: 500 },
        {
            click: LIST,
            position: { x: 600, y: 600 },
            then: [{ count: MENU, is: 0 }],
        },
    ],
});
