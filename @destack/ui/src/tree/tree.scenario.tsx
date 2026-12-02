import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { treeWorkExpanded } from "./tree.example.tsx";
import { Tree } from "./tree.tsx";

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
