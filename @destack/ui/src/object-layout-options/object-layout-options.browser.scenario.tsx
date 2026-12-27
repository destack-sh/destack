import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectLayoutOptions } from "./object-layout-options.tsx";
import { objectLayoutOptionsNotes } from "./object-layout-options.scenario.tsx";

/** Clear the grouping, then show a board, which groups again. */
export const objectLayoutOptionsBoard = defineScenario({
    of: ObjectLayoutOptions,
    interaction: viewInteraction,
    name: "board",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Grouping" } },
        {
            click: {
                role: "option",
                name: "None",
                within: { role: "combobox", name: "Grouping" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["None", "None"] }],
        },
        {
            click: { role: "radio", name: "Board" },
            then: [
                { count: { css: "[role=radio][aria-checked=true]" }, is: 1 },
                { text: { css: "[role=radio][aria-checked=true]" }, is: "Board" },
                { texts: { css: "[data-slot=select-value]" }, is: ["Priority", "None"] },
            ],
        },
    ],
});

/** Order the notes by when they are due, then clear the order again. */
export const objectLayoutOptionsOrdering = defineScenario({
    of: ObjectLayoutOptions,
    interaction: viewInteraction,
    name: "ordering",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "Due",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["Priority", "Due"] }],
        },
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "None",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["Priority", "None"] }],
        },
    ],
});

/** Group notes by their due week. */
export const objectLayoutOptionsPeriod = defineScenario({
    of: ObjectLayoutOptions,
    interaction: viewInteraction,
    name: "period",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Grouping" } },
        {
            click: {
                role: "option",
                name: "Due",
                within: { role: "combobox", name: "Grouping" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["Due", "Relative", "Due"] }],
        },
        { click: { role: "combobox", name: "Period" } },
        {
            click: {
                role: "option",
                name: "Week",
                within: { role: "combobox", name: "Period" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["Due", "Week", "Due"] }],
        },
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "Priority",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [{ texts: { css: "[data-slot=select-value]" }, is: ["None", "Priority"] }],
        },
    ],
});
