import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { SpaceFrame } from "./shell.scenario.tsx";
import { Shell } from "./shell.tsx";

/** A space's frame on a phone, its side panels laid over the shown app. */
export const shellNarrow = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "narrow",
    description: t`A space's frame on a phone, its side panels laid over the shown app.`,
    layout: "fullscreen",
    globals: { width: 390 },
    render: () => <SpaceFrame />,
    when: [
        {
            press: "ControlOrMeta+b",
            then: [
                { count: { role: "complementary", name: "Projects" }, is: 1 },
                { count: { role: "complementary", name: "Details" }, is: 0 },
            ],
        },
        {
            press: "ControlOrMeta+Alt+b",
            then: [
                { count: { role: "complementary", name: "Projects" }, is: 0 },
                { count: { role: "complementary", name: "Details" }, is: 1 },
            ],
        },
        { press: "Escape" },
    ],
    then: [
        { count: { role: "complementary", name: "Projects" }, is: 0 },
        { count: { role: "complementary", name: "Details" }, is: 0 },
    ],
});

/** A space's frame, the rail's places on the lines of the sidebar's rows. */
export const shellRows = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "rows",
    description: t`Stand the rail's places on the lines of the sidebar's rows.`,
    layout: "fullscreen",
    render: () => <SpaceFrame />,
    then: [
        {
            middles: {
                css: "[data-slot=rail-content] [data-slot=rail-item], [data-slot=panel-menu-button]",
            },
            is: [60, 89, 118, 60, 89, 118],
        },
    ],
});
