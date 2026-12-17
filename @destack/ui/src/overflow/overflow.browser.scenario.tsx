import { defineScenario } from "@destack/scenario";
import { Overflow } from "./index.ts";
import { viewInteraction } from "@destack/view/scenario";
import { more, overflowNarrow } from "./overflow.scenario.tsx";

/** Hide what does not fit, and show what is chosen from the menu in its place. */
export const overflowChooseOverflow = defineScenario({
    of: Overflow,
    interaction: viewInteraction,
    name: "chooseOverflow",
    from: overflowNarrow,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Overview" },
        },
        {
            click: more,
        },
        { click: { role: "menuitem", name: "Billing" } },
        {
            wait: 200,
            then: [
                { names: { role: "tab" }, is: ["Overview", "Roadmap", "Issues", "Billing"] },
                { name: { role: "tab", selected: true }, is: "Billing" },
            ],
        },
    ],
});
