import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Checkbox } from "./checkbox.tsx";
import { checkboxDefault } from "./checkbox.scenario.tsx";

/** The checkbox of the terms example. */
const terms = { role: "checkbox", name: "Accept the terms" };

/** Check a checkbox with Space and uncheck it from its label. */
export const checkboxCheckWithSpaceAndLabel = defineScenario({
    of: Checkbox,
    interaction: viewInteraction,
    name: "checkWithSpaceAndLabel",
    description: t`Check a checkbox with Space and uncheck it by pressing its label.`,
    from: checkboxDefault,
    parameters: {},
    when: [
        { focus: terms, then: [{ state: "checked", of: terms, is: false }] },
        { press: " ", then: [{ state: "checked", of: terms, is: true }] },
        { click: { text: "Accept the terms" }, then: [{ state: "checked", of: terms, is: false }] },
    ],
});
