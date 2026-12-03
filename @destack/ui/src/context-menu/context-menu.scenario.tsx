import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal } from "@destack/view";
import {
    ContextMenu,
    ContextMenuCheckboxItem,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuRadioGroup,
    ContextMenuRadioItem,
    ContextMenuSeparator,
    ContextMenuShortcut,
    ContextMenuTrigger,
} from "./context-menu.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the note card a reviewer right clicks. */
const styles = style.create({
    card: {
        paddingBlock: space[3],
        paddingInline: space[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
        backgroundColor: color.card,
        color: color.foreground,
    },
});

/** The actions of a note card on right click. */
export const contextMenuNoteCardActions = defineScenario({
    of: ContextMenu,
    name: "noteCardActions",
    description: t`The actions of a note card on right click.`,
    render: () => (
        <ContextMenu>
            <ContextMenuTrigger xstyle={[text.sm, styles.card]}>
                Groceries: milk, bread, apples
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem>
                    Open
                    <ContextMenuShortcut keys="enter" />
                </ContextMenuItem>
                <ContextMenuItem>Duplicate</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem variant="destructive">Delete</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    ),
});

/** The view options of a notebook on right click: a pin and one sort order. */
export const contextMenuNotebookView = defineScenario({
    of: ContextMenu,
    name: "notebookView",
    description: t`The view options of a notebook on right click: a pin and one sort order.`,
    render: () => {
        const [isPinned, setPinned] = createSignal(true);
        const [order, setOrder] = createSignal("edited");

        return (
            <ContextMenu>
                <ContextMenuTrigger xstyle={[text.sm, styles.card]}>
                    Trips: 12 notes
                </ContextMenuTrigger>
                <ContextMenuContent>
                    <ContextMenuCheckboxItem checked={isPinned()} onCheckedChange={setPinned}>
                        Pinned
                    </ContextMenuCheckboxItem>
                    <ContextMenuSeparator />
                    <ContextMenuLabel>Sort by</ContextMenuLabel>
                    <ContextMenuRadioGroup value={order()} onValueChange={setOrder}>
                        <ContextMenuRadioItem value="edited">Last edited</ContextMenuRadioItem>
                        <ContextMenuRadioItem value="title">Title</ContextMenuRadioItem>
                    </ContextMenuRadioGroup>
                </ContextMenuContent>
            </ContextMenu>
        );
    },
});

/** A note card's actions, duplicating it set on its own. */
export const contextMenuItemDefault = defineScenario({
    of: ContextMenuItem,
    name: "default",
    description: t`A note card's actions, duplicating it set on its own.`,
    render: (properties) => (
        <ContextMenu>
            <ContextMenuTrigger xstyle={[text.sm, styles.card]}>
                Groceries: milk, bread, apples
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem>Open</ContextMenuItem>
                <ContextMenuItem {...properties}>Duplicate</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    ),
});

/** A notebook's pin, set on its own. */
export const contextMenuCheckboxItemDefault = defineScenario({
    of: ContextMenuCheckboxItem,
    name: "default",
    description: t`A notebook's pin, set on its own.`,
    render: (properties) => (
        <ContextMenu>
            <ContextMenuTrigger xstyle={[text.sm, styles.card]}>Trips: 12 notes</ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuCheckboxItem checked {...properties}>
                    Pinned
                </ContextMenuCheckboxItem>
            </ContextMenuContent>
        </ContextMenu>
    ),
});

/** A notebook's sort orders, by title set on its own. */
export const contextMenuRadioItemDefault = defineScenario({
    of: ContextMenuRadioItem,
    name: "default",
    description: t`A notebook's sort orders, by title set on its own.`,
    render: (properties) => (
        <ContextMenu>
            <ContextMenuTrigger xstyle={[text.sm, styles.card]}>Trips: 12 notes</ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuRadioGroup value="edited">
                    <ContextMenuRadioItem value="edited">Last edited</ContextMenuRadioItem>
                    <ContextMenuRadioItem value="title" {...properties}>
                        Title
                    </ContextMenuRadioItem>
                </ContextMenuRadioGroup>
            </ContextMenuContent>
        </ContextMenu>
    ),
});

/** Open a context menu at the pointer. */
export const contextMenuOpenAtPointer = defineScenario({
    of: ContextMenu,
    interaction: viewInteraction,
    name: "openAtPointer",
    description: t`Open a context menu at the pointer onto its first item.`,
    from: contextMenuNoteCardActions,
    parameters: {},
    when: [
        {
            click: { text: "Groceries: milk, bread, apples" },
            button: "secondary",
            position: { x: 40, y: 120 },
        },
    ],
    then: [
        { attribute: "data-popover-open", of: { role: "menu" }, is: "undefined" },
        { attribute: "style", of: { role: "menu" }, is: "--x-left: 40px; --x-top: 120px;" },
        { focused: {}, is: "Open" },
    ],
});
