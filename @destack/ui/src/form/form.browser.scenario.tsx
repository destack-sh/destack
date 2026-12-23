import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { formTrip } from "./form.scenario.tsx";
import { Form } from "./form.tsx";

/** Submit a form by its keys from a later field, which focuses the empty title. */
export const formSubmitByKeys = defineScenario({
    of: Form,
    interaction: viewInteraction,
    name: "submitByKeys",
    from: formTrip,
    parameters: {},
    when: [{ click: { role: "textbox", name: "Email" } }, { press: "ControlOrMeta+Enter" }],
    then: [{ focused: {}, is: "Title" }],
});
