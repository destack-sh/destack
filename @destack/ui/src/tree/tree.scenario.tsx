import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, Show } from "@destack/view";
import { Tree, TreeItem, TreeItemLabel, TreeItemGroup } from "./tree.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** Notebooks and their notes as a tree, opening a note on selection. */
export const treeNotebooks = defineScenario({
    of: Tree,
    name: "notebooks",
    render: () => {
        const [note, setNote] = createSignal<string>();

        return (
            <Tree aria-label="Notebooks" value={note()} onValueChange={setNote}>
                <TreeItem value="trips" defaultExpanded>
                    <TreeItemLabel>Trips</TreeItemLabel>
                    <TreeItemGroup>
                        <TreeItem value="lisbon">
                            <TreeItemLabel>Lisbon</TreeItemLabel>
                        </TreeItem>
                        <TreeItem value="porto">
                            <TreeItemLabel>Porto</TreeItemLabel>
                        </TreeItem>
                    </TreeItemGroup>
                </TreeItem>
                <TreeItem value="recipes">
                    <TreeItemLabel>Recipes</TreeItemLabel>
                </TreeItem>
            </Tree>
        );
    },
});

/** A narrow tree whose long title stays on one line, cut with an ellipsis. */
export const treeLongTitle = defineScenario({
    of: Tree,
    name: "longTitle",
    layout: "padded",
    render: () => (
        <div style={{ width: "160px" }}>
            <Tree aria-label="Handbook">
                <TreeItem value="accounts">
                    <TreeItemLabel>Accounts and access for new contractors</TreeItemLabel>
                </TreeItem>
                <TreeItem value="holidays">
                    <TreeItemLabel>Holidays</TreeItemLabel>
                </TreeItem>
            </Tree>
        </div>
    ),
});

/** A narrow tree of nine levels, whose titles stay readable at every level. */
export const treeDeep = defineScenario({
    of: Tree,
    name: "deep",
    layout: "padded",
    render: () => (
        <div style={{ width: "240px" }}>
            <Tree aria-label="Handbook">
                <DeepItem level={1} />
            </Tree>
        </div>
    ),
});

/** Render an item with the next level open under it, nine levels in all. */
function DeepItem(properties: { readonly level: number }): JSX.Element {
    return (
        <TreeItem value={`level-${String(properties.level)}`} defaultExpanded>
            <TreeItemLabel>Chapter {properties.level} of the handbook</TreeItemLabel>
            <Show when={properties.level < 9}>
                <TreeItemGroup>
                    <DeepItem level={properties.level + 1} />
                </TreeItemGroup>
            </Show>
        </TreeItem>
    );
}

/** Notebooks as a tree with trips collapsed and work expanded. */
export const treeExpanded = defineScenario({
    of: Tree,
    name: "expanded",
    render: () => {
        const [selected, setSelected] = createSignal("");

        return (
            <>
                <Tree aria-label="Notebooks" onValueChange={setSelected}>
                    <TreeItem value="trips">
                        <TreeItemLabel>Trips</TreeItemLabel>
                        <TreeItemGroup>
                            <TreeItem value="lisbon">
                                <TreeItemLabel>Lisbon</TreeItemLabel>
                            </TreeItem>
                            <TreeItem value="porto">
                                <TreeItemLabel>Porto</TreeItemLabel>
                            </TreeItem>
                        </TreeItemGroup>
                    </TreeItem>
                    <TreeItem value="work" defaultExpanded>
                        <TreeItemLabel>Work</TreeItemLabel>
                        <TreeItemGroup>
                            <TreeItem value="plans">
                                <TreeItemLabel>Plans</TreeItemLabel>
                            </TreeItem>
                        </TreeItemGroup>
                    </TreeItem>
                    <TreeItem value="recipes">
                        <TreeItemLabel>Recipes</TreeItemLabel>
                    </TreeItem>
                </Tree>
                <output>{selected()}</output>
            </>
        );
    },
});

/** Notebooks as a tree with the Lisbon note selected inside its expanded notebook. */
export const treeSelected = defineScenario({
    of: Tree,
    name: "selected",
    render: (properties) => (
        <Tree {...properties}>
            <TreeItem value="trips" defaultExpanded>
                <TreeItemLabel>Trips</TreeItemLabel>
                <TreeItemGroup>
                    <TreeItem value="lisbon">
                        <TreeItemLabel>Lisbon</TreeItemLabel>
                    </TreeItem>
                    <TreeItem value="porto">
                        <TreeItemLabel>Porto</TreeItemLabel>
                    </TreeItem>
                </TreeItemGroup>
            </TreeItem>
            <TreeItem value="recipes">
                <TreeItemLabel>Recipes</TreeItemLabel>
            </TreeItem>
        </Tree>
    ),
    when: [
        {
            set: {
                "aria-label": "Notebooks",
                defaultValue: "lisbon",
            },
        },
    ],
});

/** Move through a tree, expanding and entering parents. */
export const treeMoveThroughItems = defineScenario({
    of: Tree,
    interaction: viewInteraction,
    name: "moveThroughItems",
    from: treeExpanded,
    parameters: {},
    when: [
        {
            focus: { role: "treeitem", name: "Trips" },
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Work" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Plans" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Work" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Lisbon" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Porto" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Recipes" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Trips" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
        {
            press: "r",
            then: [
                { focused: {}, is: "Recipes" },
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: false },
            ],
        },
    ],
});

/** Select tree items with Enter and a click. */
export const treeSelectWithEnterAndClick = defineScenario({
    of: Tree,
    interaction: viewInteraction,
    name: "selectWithEnterAndClick",
    from: treeExpanded,
    parameters: {},
    when: [
        {
            press: "Enter",
            target: { role: "treeitem", name: "Recipes" },
            then: [
                { texts: { role: "treeitem", selected: true }, is: ["Recipes"] },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
        {
            click: { role: "treeitem", name: "Plans" },
            then: [
                { texts: { role: "treeitem", selected: true }, is: ["Plans"] },
                { text: { role: "status" }, is: "plans" },
            ],
        },
    ],
});

/** Toggle a parent from its caret alone, and select it from the rest of its row. */
export const treeToggleFromCaret = defineScenario({
    of: Tree,
    interaction: viewInteraction,
    name: "toggleFromCaret",
    from: treeExpanded,
    parameters: {},
    when: [
        {
            click: {
                css: "[data-value=trips] > [data-slot=tree-item-row] [data-slot=tree-item-toggle]",
            },
            then: [
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            click: {
                css: "[data-value=trips] > [data-slot=tree-item-row] [data-slot=tree-item-title]",
            },
            then: [
                { state: "expanded", of: { role: "treeitem", name: "Trips" }, is: true },
                { text: { role: "status" }, is: "trips" },
            ],
        },
    ],
});

/** Keep the focus on a letter typed with a shortcut modifier. */
export const treeIgnoreShortcutLetters = defineScenario({
    of: Tree,
    interaction: viewInteraction,
    name: "ignoreShortcutLetters",
    from: treeExpanded,
    parameters: {},
    when: [
        { focus: { role: "treeitem", name: "Trips" } },
        { press: "Control+r" },
        { press: "Meta+r" },
        { press: "Alt+r" },
    ],
    then: [{ focused: {}, is: "Trips" }],
});
