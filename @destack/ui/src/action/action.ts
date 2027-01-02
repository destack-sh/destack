import { argument, select, t } from "@destack/locale";
import {
    currentObject,
    defineAction,
    definePlaceKey,
    field,
    METHOD_KEYBINDINGS,
} from "@destack/object";
import { schema } from "@destack/schema";

/** The items a person is on in a list: the selection the one they are at is in, else that one. */
export const items = definePlaceKey({ name: "items", schema: schema.array(schema.string()) });

/** Select everything the list shows. */
export const selectAll = defineAction({
    name: "item.selectAll",
    title: t.context("action")`Select all`,
    icon: "list-checks",
    category: t.context("title")`Edit`,
    keybinding: "mod+a",
});

/** Clear the selection of the list. */
export const clearSelection = defineAction({
    name: "item.clearSelection",
    title: t.context("action")`Clear selection`,
    icon: "x",
    category: t.context("title")`Edit`,
    keybinding: "escape",
});

/** Select the item, or take it out of the selection. */
export const toggleSelection = defineAction({
    name: "item.toggleSelection",
    title: t.context("action")`Select`,
    icon: "square-check",
    category: t.context("title")`Edit`,
    keybinding: "x",
});

/** Open the item. */
export const openItem = defineAction({
    name: "item.open",
    title: t.context("action")`Open`,
    icon: "arrow-up-right",
    category: t.context("title")`Edit`,
    keybinding: "enter",
    input: { items },
});

/** Show the item beside its list, or close the one shown. */
export const peekItem = defineAction({
    name: "item.peek",
    title: t.context("action")`Open side by side`,
    icon: "panel-right-open",
    category: t.context("title")`Navigation`,
    keybinding: "space",
});

/** Open the object the person is on in a tab of its own. */
export const openTab = defineAction({
    name: "object.openTab",
    title: t.context("action")`Open in new tab`,
    icon: "square-arrow-up-right",
    category: t.context("title")`Navigation`,
    input: { object: currentObject },
});

/** Close the item, returning to where it was opened. */
export const closeItem = defineAction({
    name: "item.close",
    title: t.context("action")`Close`,
    icon: "x",
    category: t.context("title")`Navigation`,
    keybinding: "escape",
});

/** Show the item after the one shown. */
export const nextItem = defineAction({
    name: "item.next",
    title: t.context("action")`Next`,
    icon: "chevron-down",
    category: t.context("title")`Navigation`,
    keybinding: "j",
});

/** Show the item before the one shown. */
export const previousItem = defineAction({
    name: "item.previous",
    title: t.context("action")`Previous`,
    icon: "chevron-up",
    category: t.context("title")`Navigation`,
    keybinding: "k",
});

/** Move the items to a section of their list, such as a board's column. */
export const moveItemsTo = defineAction({
    name: "item.moveTo",
    title: t.context("action")`Move to…`,
    icon: "folder-input",
    category: t.context("title")`Edit`,
    input: { items, section: field.string().labeled(t.context("label")`section`) },
});

/** The directions items move in: a step up or down their list, or a section left or right. */
export const DIRECTIONS = field
    .enum({
        up: { title: t.context("option")`Up`, icon: "arrow-up" },
        down: { title: t.context("option")`Down`, icon: "arrow-down" },
        left: { title: t.context("option")`Left`, icon: "arrow-left" },
        right: { title: t.context("option")`Right`, icon: "arrow-right" },
    })
    .labeled(t.context("label")`direction`);

/** What a move does, by its direction. */
export const MOVE = t.context("action")`${select(argument("direction"), {
    up: "Move up",
    down: "Move down",
    left: "Move left",
    other: "Move right",
})}`;

/** Move the items a step up or down their list, or to the section on the left or right. */
export const moveItems = defineAction({
    name: "item.move",
    title: t.context("action")`Move`,
    icon: "move",
    summary: MOVE,
    category: t.context("title")`Edit`,
    keybinding: [
        { keys: "mod+shift+up", input: { direction: "up" } },
        { keys: "mod+shift+down", input: { direction: "down" } },
        { keys: "mod+shift+left", input: { direction: "left" } },
        { keys: "mod+shift+right", input: { direction: "right" } },
    ],
    input: { items, direction: DIRECTIONS },
});

/** Nest the items a level deeper, under the item above them. */
export const indentItems = defineAction({
    name: "item.indent",
    title: t.context("action")`Indent`,
    icon: "list-indent-increase",
    category: t.context("title")`Edit`,
    keybinding: "tab",
    input: { items },
});

/** Lift the items a level out of the item they nest under. */
export const outdentItems = defineAction({
    name: "item.outdent",
    title: t.context("action")`Outdent`,
    icon: "list-indent-decrease",
    category: t.context("title")`Edit`,
    keybinding: "shift+tab",
    input: { items },
});

/** Save the item as a file. */
export const downloadItem = defineAction({
    name: "item.download",
    title: t.context("action")`Download`,
    icon: "download",
    category: t.context("title")`File`,
    input: { items: items.exactOptional() },
});

/** Send the item again after it failed. */
export const retryItem = defineAction({
    name: "item.retry",
    title: t.context("action")`Try again`,
    icon: "rotate-cw",
    category: t.context("title")`File`,
    input: { items },
});

/** Choose files to add where the person is. */
export const attachFiles = defineAction({
    name: "file.attach",
    title: t.context("action")`Add files`,
    icon: "paperclip",
    category: t.context("title")`File`,
});

/** Show what the person sees closer. */
export const zoomIn = defineAction({
    name: "view.zoomIn",
    title: t.context("action")`Zoom in`,
    icon: "zoom-in",
    category: t.context("title")`View`,
    keybinding: ["plus", "="],
});

/** Show more of what the person sees. */
export const zoomOut = defineAction({
    name: "view.zoomOut",
    title: t.context("action")`Zoom out`,
    icon: "zoom-out",
    category: t.context("title")`View`,
    keybinding: "-",
});

/** Show what the person sees closer, or all of it again. */
export const toggleZoom = defineAction({
    name: "view.toggleZoom",
    title: t.context("action")`Zoom`,
    icon: "zoom-in-area",
    category: t.context("title")`View`,
    keybinding: "z",
});

/** Show the view at its own size, a zoom of 100%. */
export const resetZoom = defineAction({
    name: "view.resetZoom",
    title: t.context("action")`Zoom to 100%`,
    icon: "zoom-reset",
    category: t.context("title")`View`,
});

/** Show all of what the person sees. */
export const zoomToFit = defineAction({
    name: "view.zoomToFit",
    title: t`Zoom to fit`,
    icon: "scan",
    category: t.context("title")`View`,
    keybinding: ["shift+1", "0"],
});

/** Show the selected items as close as they fit. */
export const zoomToSelection = defineAction({
    name: "view.zoomToSelection",
    title: t.context("action")`Zoom to selection`,
    icon: "scan-search",
    category: t.context("title")`View`,
    keybinding: "shift+2",
});

/** Write the title of the item where it stands. */
export const renameItem = defineAction({
    name: "item.rename",
    title: t.context("action")`Rename`,
    icon: "pencil",
    category: t.context("title")`Edit`,
    keybinding: "f2",
    input: { items },
});

/** Add an item where the person is. */
export const createItem = defineAction({
    name: "item.create",
    title: t.context("action")`Add`,
    icon: "plus",
    category: t.context("title")`Edit`,
    keybinding: "c",
});

/** Add a copy of the selected items. */
export const duplicateItems = defineAction({
    name: "item.duplicate",
    title: t.context("action")`Duplicate`,
    icon: "copy-plus",
    category: t.context("title")`Edit`,
    keybinding: METHOD_KEYBINDINGS.copy,
    input: { items },
});

/** Remove the selected items. */
export const removeItems = defineAction({
    name: "item.remove",
    title: t.context("action")`Delete`,
    icon: "trash",
    category: t.context("title")`Edit`,
    keybinding: METHOD_KEYBINDINGS.delete,
    isRemoval: true,
    input: { items },
});

/** Open the menu of what the person is on, as the menu key does. */
export const openMenu = defineAction({
    name: "item.openMenu",
    title: t.context("action")`Open menu`,
    icon: "ellipsis",
    category: t.context("title")`Edit`,
    keybinding: "shift+f10",
});

/** Hide the column. */
export const hideColumn = defineAction({
    name: "column.hide",
    title: t.context("action")`Hide`,
    icon: "eye-off",
    category: t.context("title")`View`,
});

/** Show what the keys do where the person is. */
export const showShortcuts = defineAction({
    name: "shortcuts.show",
    title: t.context("action")`Keyboard shortcuts`,
    icon: "keyboard",
    category: t.context("title")`Help`,
    keybinding: "mod+/",
    focus: "any",
});
