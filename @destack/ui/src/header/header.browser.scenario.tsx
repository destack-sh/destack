import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Header } from "./header.tsx";
import { headerPane } from "./header.scenario.tsx";

/** Show an action's words whole in a wide header, without a hint that repeats them. */
export const headerWholeAction = defineScenario({
    of: Header,
    interaction: viewInteraction,
    name: "wholeAction",
    description: t`Show an action's words whole in a wide header, without a hint that repeats them.`,
    from: headerPane,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "New note" },
            then: [{ count: { role: "tooltip" }, is: 0 }],
        },
    ],
});
