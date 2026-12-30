import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Prose } from "../prose/prose.tsx";
import "../prose/prose.css";
import { SpaceFrame } from "./shell.scenario.tsx";
import { Shell } from "./shell.tsx";

/** A space's frame on a phone, its rail and its side panels laid over the shown app. */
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
                { count: { role: "navigation", name: "Apps" }, is: 1 },
                { count: { role: "complementary", name: "Projects" }, is: 1 },
                { count: { role: "complementary", name: "Details" }, is: 0 },
            ],
        },
        {
            press: "ControlOrMeta+Alt+b",
            then: [
                { count: { role: "navigation", name: "Apps" }, is: 0 },
                { count: { role: "complementary", name: "Projects" }, is: 0 },
                { count: { role: "complementary", name: "Details" }, is: 1 },
            ],
        },
        { press: "Escape" },
    ],
    then: [
        { count: { role: "navigation", name: "Apps" }, is: 0 },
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

/** A space's frame in a small window, both side panels leaving the shown app its least width. */
export const shellSmall = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "small",
    layout: "fullscreen",
    globals: { width: 1024 },
    render: () => <SpaceFrame />,
    then: [
        { style: "width", of: { css: "[data-slot=shell-start]" }, is: "256px" },
        { style: "width", of: { css: "[data-slot=shell-end]" }, is: "288px" },
    ],
});

/** A space's frame whose sidebar shrinks by the keys to its least width. */
export const shellLeast = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "least",
    layout: "fullscreen",
    globals: { width: 1280 },
    render: () => <SpaceFrame />,
    when: [
        { focus: { css: "[data-slot=shell-start] [role=separator]" } },
        ...Array.from({ length: 8 }, () => ({ press: "ArrowLeft" })),
    ],
    then: [{ style: "width", of: { css: "[data-slot=shell-start]" }, is: "192px" }],
});

/**
 * The most elements one more element may restyle in the shell.
 *
 * It restyles 13, and 140 under a rule that reaches everything below what changes.
 */
const RESTYLE_LIMIT = 40;

/** A page in a space's frame, which one more element hardly restyles. */
export const shellRestyle = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "restyle",
    layout: "fullscreen",
    globals: { width: 1280 },
    render: () => (
        <SpaceFrame>
            <Prose innerHTML="<h1>Release notes</h1><p>Spaces sync.</p><ul><li>Builds reuse packages.</li></ul>" />
        </SpaceFrame>
    ),
    then: [{ restyles: { css: "[data-slot=prose]" }, atMost: RESTYLE_LIMIT }],
});
