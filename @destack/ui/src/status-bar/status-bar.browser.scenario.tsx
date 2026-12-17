import { defineScenario } from "@destack/scenario";
import { StatusBar } from "./status-bar.tsx";
import { layoutInteraction } from "@destack/view/scenario";
import { MORE, statusBarNarrow, statusBarSpace } from "./status-bar.scenario.tsx";

/** Send the lowest priorities to the menu in a narrow window, and list them there. */
export const statusBarOverflow = defineScenario({
    of: StatusBar,
    interaction: layoutInteraction,
    name: "overflow",
    from: statusBarNarrow,
    parameters: {},
    when: [
        {
            click: MORE,
            then: [
                {
                    names: { role: "menuitem" },
                    is: ["Workflows", "Installs", "3 of 12 selected", "Priority"],
                },
            ],
        },
    ],
});

/** End the last group where the bar's content ends. */
export const statusBarEnds = defineScenario({
    of: StatusBar,
    interaction: layoutInteraction,
    name: "ends",
    from: statusBarSpace,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                {
                    ends: {
                        css: "[data-slot=status-bar], [data-slot=status-bar-group]:last-of-type",
                    },
                    is: [1272, 1272],
                },
            ],
        },
    ],
});
