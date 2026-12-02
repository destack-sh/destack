import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { listBoxLabelGrid, listBoxNotebook } from "./list-box.example.tsx";
import { ListBox } from "./list-box.tsx";

/** Move through a list box with the keys and choose with Space. */
export const listBoxMoveAndChoose = defineScenario({
    of: ListBox,
    interaction: viewInteraction,
    name: "moveAndChoose",
    description: t`Move the focus with the arrow keys past an unavailable option, stopping at the end, choose with Space, and jump with Home and a typed letter.`,
    from: listBoxNotebook,
    parameters: {},
    when: [
        {
            focus: { role: "option", name: "Work" },
            then: [
                { focused: {}, is: "Work" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: " ",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Trips" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
        {
            press: "r",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
    ],
});

/** Move through a list box's grid by rows and columns, the focus selecting. */
export const listBoxMoveThroughGrid = defineScenario({
    of: ListBox,
    interaction: viewInteraction,
    name: "moveThroughGrid",
    description: t`Move the focus along a row and down a column of a grid layout, to the row's end and the grid's start, each option it lands on selected.`,
    from: listBoxLabelGrid,
    parameters: {},
    when: [
        {
            focus: { role: "option", name: "Urgent" },
            then: [
                { focused: {}, is: "Urgent" },
                { name: { role: "option", selected: true }, is: "Urgent" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Later" },
                { name: { role: "option", selected: true }, is: "Later" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Done" },
                { name: { role: "option", selected: true }, is: "Done" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Someday" },
                { name: { role: "option", selected: true }, is: "Someday" },
            ],
        },
        {
            press: "Control+Home",
            then: [
                { focused: {}, is: "Urgent" },
                { name: { role: "option", selected: true }, is: "Urgent" },
            ],
        },
    ],
});
