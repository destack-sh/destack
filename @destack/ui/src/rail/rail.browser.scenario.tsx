import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { railBesideSidebar } from "./rail.scenario.tsx";
import { Rail } from "./rail.tsx";

/** Hover an app on the rail to read its name in a hint. */
export const railHintName = defineScenario({
    of: Rail,
    interaction: viewInteraction,
    name: "hintName",
    description: t`Hover an app on the rail to read its name in a hint.`,
    from: railBesideSidebar,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Pages" } },
        { wait: 1000, then: [{ count: { role: "tooltip", name: "Pages" }, is: 1 }] },
    ],
});
