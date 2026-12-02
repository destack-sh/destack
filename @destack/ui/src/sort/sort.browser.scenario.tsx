import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { sortTasks } from "./sort.example.tsx";
import { Sort } from "./sort.tsx";

/** The fields of an order. */
const items = { css: "[data-slot=sort-item]" };

/** Turn a field around, then remove each, which closes the panel. */
export const sortReverseAndRemove = defineScenario({
    of: Sort,
    interaction: viewInteraction,
    name: "reverseAndRemove",
    description: t`Turn a field around, then remove each, which closes the panel.`,
    from: sortTasks,
    parameters: {},
    when: [
        { click: { role: "button", name: "2 sorts" }, then: [{ count: items, is: 2 }] },
        {
            click: { role: "button", name: "Newest first" },
            then: [{ focused: {}, is: "Oldest first" }],
        },
        {
            click: { css: "[data-slot=sort-item][aria-label=Due] [data-slot=sort-remove]" },
            then: [{ focused: {}, is: "Remove sort" }],
        },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Sort" },
                { count: items, is: 0 },
            ],
        },
    ],
});
