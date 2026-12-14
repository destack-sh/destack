import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Inspector, InspectorEmpty } from "./inspector.tsx";

/** An inspector beside a tab that selects nothing and shows no object. */
export const inspectorEmpty = defineScenario({
    of: Inspector,
    interaction: viewInteraction,
    name: "empty",
    description: t`An inspector beside a tab that selects nothing and shows no object.`,
    render: (properties) => (
        <Inspector {...properties}>
            <InspectorEmpty />
        </Inspector>
    ),
    then: [{ count: { text: "No selection" }, is: 1 }],
});
