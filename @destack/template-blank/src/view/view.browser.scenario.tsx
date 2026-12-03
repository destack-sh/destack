import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { start } from "./view.ts";

/** Show Destack's mark on the empty start page. */
export const startMark = defineScenario({
    of: start,
    interaction: viewInteraction,
    name: "mark",
    description: t`Show Destack's mark on the empty start page.`,
    parameters: {},
    when: [],
    then: [{ count: { role: "img", name: "Destack" }, is: 1 }],
});
