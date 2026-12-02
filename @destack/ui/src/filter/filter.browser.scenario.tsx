import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { filterTasks } from "./filter.example.tsx";
import { Filter } from "./filter.tsx";

/** The buttons of what conditions compare with. */
const values = { css: "[data-slot=filter-value]" };

/** Add a value by its name, then a text by its field, and remove both by the keyboard. */
export const filterAddAndRemoveByKeyboard = defineScenario({
    of: Filter,
    interaction: viewInteraction,
    name: "addAndRemoveByKeyboard",
    description: t`Add a value by its name, then a text by its field, and remove both by the keyboard.`,
    from: filterTasks,
    parameters: {},
    when: [
        { press: "f", then: [{ focused: {}, is: "Filter by…" }] },
        { fill: { role: "combobox", name: "Filter by…" }, value: "grace" },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Grace" },
                { count: values, is: 2 },
                { visible: { text: "Book the train" }, is: false },
            ],
        },
        { press: "f" },
        { fill: { role: "combobox", name: "Filter by…" }, value: "title" },
        { press: "Enter", then: [{ focused: {}, is: "Title" }] },
        { fill: { role: "textbox", name: "Title" }, value: "pa" },
        { press: "Enter", then: [{ focused: {}, is: "pa" }] },
        { press: "Tab" },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Remove filter" },
                { count: values, is: 2 },
            ],
        },
        { press: "Enter", then: [{ count: values, is: 1 }] },
    ],
});
