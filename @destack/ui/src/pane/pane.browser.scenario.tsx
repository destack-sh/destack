import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { PaneGroup } from "./index.ts";
import { paneSaved } from "./pane.scenario.tsx";

/** The bar of the pane with the plan. */
const BAR = { css: '[data-slot=pane-header]:has(a[href="?file=plan.md"])' } as const;

/** The titles of its tabs. */
const TABS = { css: `${BAR.css} [role=tab]` } as const;

/** The tab that pane shows. */
const SELECTED = { css: `${BAR.css} [role=tab][aria-selected=true]` } as const;

/** Drop a tab on the empty part of another pane's bar, after its last tab. */
export const paneDropOnBar = defineScenario({
    of: PaneGroup,
    interaction: viewInteraction,
    name: "dropOnBar",
    from: paneSaved,
    parameters: {},
    when: [
        { pointerMove: { role: "tab", name: "README.md" } },
        { pointerDown: {} },
        { pointerMove: BAR, position: { x: 470, y: 20 } },
        { pointerMove: BAR, position: { x: 474, y: 21 } },
        { pointerUp: {} },
        {
            wait: 100,
            then: [
                { texts: TABS, is: ["plan.md", "tabs.tsx", "pane.tsx", "README.md"] },
                { focused: {}, is: "README.md" },
                { name: SELECTED, is: "README.md" },
            ],
        },
    ],
});

/** Split a pane by dropping one of its tabs on its bottom edge. */
export const paneSplitBelow = defineScenario({
    of: PaneGroup,
    interaction: viewInteraction,
    name: "splitBelow",
    from: paneSaved,
    parameters: {},
    when: [
        { pointerMove: { role: "tab", name: "tabs.tsx" } },
        { pointerDown: {} },
        { pointerMove: BAR, position: { x: 200, y: 200 } },
        { pointerMove: BAR, position: { x: 200, y: 380 } },
        { pointerUp: {} },
        {
            wait: 300,
            then: [
                { texts: TABS, is: ["plan.md", "pane.tsx"] },
                { focused: {}, is: "tabs.tsx" },
            ],
        },
    ],
});
