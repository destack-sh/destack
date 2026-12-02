import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { gridListSymbols } from "./grid-list.example.tsx";
import { GridList } from "./grid-list.tsx";

/** Move through a grid list's rows and columns and pick with Enter. */
export const gridListMoveAndPick = defineScenario({
    of: GridList,
    interaction: viewInteraction,
    name: "moveAndPick",
    description: t`Focus a cell and move along its row, down a column across a section's heading and to the row's end, and pick it with Enter.`,
    from: gridListSymbols,
    parameters: {},
    when: [
        {
            focus: { role: "gridcell", name: "plus-minus" },
            then: [
                { focused: {}, is: "plus-minus" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "multiplication" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "almost equal" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "summation" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "square root" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "square root" },
                { text: { role: "status" }, is: "square root" },
            ],
        },
    ],
});
