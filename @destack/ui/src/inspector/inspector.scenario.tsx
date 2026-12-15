import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Inspector } from "./inspector.tsx";

/** An empty inspector beside a tab that selects nothing. */
export const inspectorEmpty = defineScenario({
    of: Inspector,
    interaction: viewInteraction,
    name: "empty",
    description: t`An empty inspector beside a tab that selects nothing.`,
    render: (properties) => <Inspector {...properties} />,
    then: [{ count: { css: "[data-slot=inspector] [data-slot]" }, is: 0 }],
});
