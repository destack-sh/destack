import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { Tree, TreeItem, TreeItemLabel, TreeItemGroup } from "./tree.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** Notebooks and their notes as a tree, opening a note on selection. */
export const treeNotebooks = defineScenario({
    of: Tree,
    name: "notebooks",
    description: t`Notebooks and their notes as a tree, opening a note on selection.`,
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
    description: t`A narrow tree whose long title stays on one line, cut with an ellipsis.`,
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

/** Notebooks as a tree with trips collapsed and work expanded. */
export const treeWorkExpanded = defineScenario({
    of: Tree,
    name: "workExpanded",
    description: t`Notebooks as a tree with trips collapsed and work expanded, reporting the item a person selects.`,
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
export const treeLisbonSelected = defineScenario({
    of: Tree,
    name: "lisbonSelected",
    description: t`Notebooks as a tree with the Lisbon note selected inside its expanded notebook.`,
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
    description: t`Move through visible items, expand and enter parents, and return to them.`,
    from: treeWorkExpanded,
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
    description: t`Select the focused item with Enter and a clicked item, reporting each.`,
    from: treeWorkExpanded,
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

/** Keep the focus on a letter typed with a shortcut modifier. */
export const treeIgnoreShortcutLetters = defineScenario({
    of: Tree,
    interaction: viewInteraction,
    name: "ignoreShortcutLetters",
    description: t`Leave the focus in place on a letter typed with a shortcut modifier.`,
    from: treeWorkExpanded,
    parameters: {},
    when: [
        { focus: { role: "treeitem", name: "Trips" } },
        { press: "Control+r" },
        { press: "Meta+r" },
        { press: "Alt+r" },
    ],
    then: [{ focused: {}, is: "Trips" }],
});
