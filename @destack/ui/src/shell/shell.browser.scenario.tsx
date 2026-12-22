import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { SpaceFrame } from "./shell.scenario.tsx";
import { Shell } from "./shell.tsx";

/** A space's frame on a phone, its side panels laid over the shown app. */
export const shellNarrow = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "narrow",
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

/** A space's frame, the rail's places as tiles. */
export const shellRows = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "rows",
    layout: "fullscreen",
    render: () => <SpaceFrame />,
});

/** Fold both side panels by keys, which leaves their room to the shown app, then unfold them. */
export const shellFold = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "fold",
    layout: "fullscreen",
    render: () => <SpaceFrame />,
    when: [
        {
            press: "ControlOrMeta+b",
            then: [
                { count: { role: "complementary", name: "Projects" }, is: 0 },
                { count: { role: "complementary", name: "Details" }, is: 1 },
            ],
        },
        {
            press: "ControlOrMeta+Alt+b",
            then: [{ count: { role: "complementary", name: "Details" }, is: 0 }],
        },
        {
            press: "ControlOrMeta+b",
            then: [{ count: { role: "complementary", name: "Projects" }, is: 1 }],
        },
    ],
});
