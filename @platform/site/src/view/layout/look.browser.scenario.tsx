import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { LookMenu } from "./look";

/** Pick dark, then open the themes, preview one while it is pointed at, and pick a font. */
export const look = defineScenario({
    of: LookMenu,
    interaction: viewInteraction,
    name: "look",
    description: t`Pick dark, then open the themes, preview one while it is pointed at, and pick a font.`,
    layout: "padded",
    render: () => <LookMenu />,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Appearance" },
            then: [{ visible: { role: "dialog" }, is: true }],
        },
        { click: { role: "radio", name: "dark" } },
        { press: "Escape" },
        {
            click: { role: "button", name: "Theme" },
            then: [{ visible: { role: "dialog" }, is: true }],
        },
        { pointerMove: { role: "radio", name: "titan" } },
        { click: { role: "radio", name: "Newsreader" } },
    ],
});
