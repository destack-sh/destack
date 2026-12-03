import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { statusBarNarrow, statusBarSpace } from "./status-bar.scenario.tsx";
import { StatusBar } from "./status-bar.tsx";

/** The menu of the statuses that do not fit. */
const MORE = { role: "button", name: "More" } as const;

/** Reach the bar's buttons by the keys, its other items only telling. */
export const statusBarFocus = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "focus",
    description: t`Reach the bar's buttons by the keys, its other items only telling.`,
    from: statusBarSpace,
    parameters: {},
    when: [
        {
            press: "Tab",
            then: [
                { count: { role: "button", name: "2 running" }, is: 1 },
                { count: { role: "button", name: "Priority" }, is: 1 },
                { visible: MORE, is: false },
                { count: { text: "Offline · 3 changes waiting" }, is: 1 },
            ],
        },
    ],
});

/** Open the workflows' panel, a row for each running workflow. */
export const statusBarPanel = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "panel",
    description: t`Open the workflows' panel, a row for each running workflow.`,
    from: statusBarSpace,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "2 running" },
            then: [
                { visible: { text: "Import contacts" }, is: true },
                { visible: { text: "Send invoices" }, is: true },
            ],
        },
    ],
});

/** Send the lowest priorities to the menu in a narrow window, and list them there. */
export const statusBarOverflow = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "overflow",
    description: t`Send the lowest priorities to the menu in a narrow window, and list them there.`,
    from: statusBarNarrow,
    parameters: {},
    when: [
        {
            click: MORE,
            then: [
                { visible: { text: "Offline · 3 changes waiting" }, is: true },
                { visible: { role: "menuitem", name: "Priority" }, is: true },
            ],
        },
    ],
});
