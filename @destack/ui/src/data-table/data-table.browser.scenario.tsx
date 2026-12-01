import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { dataTableTasks } from "./data-table.example.tsx";
import { DataTable } from "./data-table.tsx";

/** The table's body rows. */
const rows = { css: "[data-slot=data-table] tbody tr" };

/** Narrow the tasks to one status, then rename a task in place. */
export const dataTableFilterAndRename = defineScenario({
    of: DataTable,
    interaction: viewInteraction,
    name: "filterAndRename",
    description: t`Narrow the tasks to one status, then rename a task in place.`,
    from: dataTableTasks,
    parameters: {},
    when: [
        { click: { role: "button", name: "Filter" }, then: [{ focused: {}, is: "Filter by…" }] },
        { click: { role: "option", name: "Status" }, then: [{ count: rows, is: 4 }] },
        { click: { role: "option", name: "Doing 2" }, then: [{ count: rows, is: 2 }] },
        { press: "Escape" },
        { click: { text: "Record the demo" } },
        { press: "Enter", then: [{ focused: {}, is: "Title" }] },
        { fill: { role: "textbox", name: "Title" }, value: "Record the launch demo" },
        { press: "Enter", then: [
                { visible: { text: "Record the launch demo" }, is: true },
            ] },
    ],
});
