import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { LookPicker } from "./look";

/** Preview a theme while it is pointed at, then pick another. */
export const look = defineScenario({
    of: LookPicker,
    interaction: viewInteraction,
    name: "look",
    layout: "padded",
    render: () => <LookPicker />,
    parameters: {},
    when: [
        { pointerMove: { role: "radio", name: "Titan" } },
        { click: { role: "radio", name: "Enceladus" } },
    ],
});
