import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { DataTable } from "./data-table.tsx";
import { dataTableDefault } from "./data-table.example.tsx";

/** Move between a data table's cells with the arrow keys, Home and End. */
export const dataTableMoveBetweenCells = defineScenario({
    of: DataTable,
    interaction: viewInteraction,
    name: "moveBetweenCells",
    description: t`Move the focus between a data table's cells with the arrow keys, Home and End, onto a cell's single control.`,
    from: dataTableDefault,
    parameters: {},
    when: [
        {
            focus: { css: "tbody tr:first-child td[data-column=title]" },
            then: [{ focused: {}, is: "Groceries" }],
        },
        { press: "ArrowDown", then: [{ focused: {}, is: "Trip to Lisbon" }] },
        { press: "ArrowRight", then: [{ focused: {}, is: "940" }] },
        { press: "Home", then: [{ focused: {}, is: "Select row" }] },
    ],
});

/** Jump to a row's ends, a page down and the grid's ends. */
export const dataTableJumpToEnds = defineScenario({
    of: DataTable,
    interaction: viewInteraction,
    name: "jumpToEnds",
    description: t`Move the focus to a row's last cell with End, a page of rows down with Page Down, and to the grid's last and first cells with Control and End or Home.`,
    from: dataTableDefault,
    parameters: {},
    when: [
        {
            focus: { css: "tbody tr:first-child td[data-column=title]" },
            then: [{ focused: {}, is: "Groceries" }],
        },
        { press: "End", then: [{ focused: {}, is: "18" }] },
        { press: "PageDown", then: [{ focused: {}, is: "455" }] },
        { press: "PageUp", then: [{ focused: {}, is: "Words" }] },
        { press: "Control+End", then: [{ focused: {}, is: "455" }] },
        { press: "Control+Home", then: [{ focused: {}, is: "Select all" }] },
    ],
});
