import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { SpaceFrame } from "./shell.scenario.tsx";
import { Shell } from "./shell.tsx";

/** The inspector's region. */
const DETAILS = { role: "complementary", name: "Details" } as const;

/** The sidebar's region. */
const PROJECTS = { role: "complementary", name: "Projects" } as const;

/** The bar at the bottom. */
const BAR = { role: "navigation", name: "Space" } as const;

/** A space's frame on a tablet, its inspector over the dimmed content beside the sidebar. */
export const shellMedium = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "medium",
    layout: "fullscreen",
    globals: { device: "tablet" },
    render: () => <SpaceFrame />,
    when: [
        // open the inspector over the content, and close it by a press beside it
        {
            press: "ControlOrMeta+Alt+b",
            then: [
                { count: DETAILS, is: 1 },
                { style: "width", of: { css: "[data-slot=shell-end]" }, is: "384px" },
                { count: { css: "[data-slot=shell-content][inert]" }, is: 1 },
            ],
        },
        {
            click: { css: "[data-slot=shell-scrim]" },
            position: { x: 20, y: 400 },
            then: [
                { count: DETAILS, is: 0 },
                { count: PROJECTS, is: 1 },
            ],
        },
    ],
});

/** A space's frame on a phone, its inspector a sheet that grows and closes by its bar. */
export const shellCompact = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "compact",
    layout: "fullscreen",
    globals: { device: "phone" },
    render: () => <SpaceFrame />,
    when: [
        { press: "ControlOrMeta+Alt+b", then: [{ count: DETAILS, is: 1 }] },
        {
            press: "Tab",
            then: [
                {
                    count: { role: "separator", name: "Resize", within: DETAILS },
                    is: 1,
                },
            ],
        },
        { click: { css: "[data-slot=shell-grip]" } },
        {
            wait: 400,
            then: [{ style: "height", of: { css: "[data-slot=shell-end]" }, is: "729.547px" }],
        },
        { press: "Escape", then: [{ count: DETAILS, is: 0 }] },

        // open the apps from the bar, which their sheet covers, and close them beside it
        {
            click: { role: "button", name: "Apps", within: BAR },
            then: [
                { count: { role: "navigation", name: "Apps" }, is: 1 },
                { count: PROJECTS, is: 1 },
                { count: { css: "[data-slot=shell-bar][inert]" }, is: 1 },
            ],
        },
        {
            click: { css: "[data-slot=shell-scrim]" },
            position: { x: 380, y: 200 },
            then: [
                { count: PROJECTS, is: 0 },
                { count: { css: "[data-slot=shell-bar][inert]" }, is: 0 },
            ],
        },
    ],
});

/** A space's frame on a phone on its side, the content up to the phone's edges. */
export const shellLandscape = defineScenario({
    of: Shell,
    interaction: viewInteraction,
    name: "landscape",
    layout: "fullscreen",
    globals: { device: "phone", orientation: "landscape" },
    render: () => <SpaceFrame />,
    when: [{ press: "ControlOrMeta+Alt+b", then: [{ count: DETAILS, is: 1 }] }],
});
