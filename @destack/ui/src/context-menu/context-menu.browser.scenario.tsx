import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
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
    render: () => (
        <ContextMenu>
            <ContextMenuTrigger xstyle={styles.list}>Groceries</ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem>Open</ContextMenuItem>
                <ContextMenuItem>Delete</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    ),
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
