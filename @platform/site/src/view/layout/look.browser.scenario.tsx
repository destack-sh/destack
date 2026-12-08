import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { LookMenu } from "./look";

/** Open the themes, preview one while it is pointed at, then pick another. */
export const look = defineScenario({
    of: LookMenu,
    interaction: viewInteraction,
    name: "look",
    description: t`Open the themes, preview one while it is pointed at, then pick another.`,
    layout: "padded",
    render: () => <LookMenu />,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Theme" },
            then: [{ visible: { role: "dialog" }, is: true }],
        },
        { pointerMove: { role: "radio", name: "titan" } },
        { click: { role: "radio", name: "enceladus" } },
    ],
});
