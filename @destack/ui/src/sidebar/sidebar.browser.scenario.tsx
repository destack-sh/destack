import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { sidebarNotebooks } from "./sidebar.example.tsx";
import { Sidebar } from "./sidebar.tsx";

/** The sidebar's rail along its page-facing edge. */
const rail = { css: "[data-slot=sidebar-rail]" };

/** The sidebar. */
const sidebar = { css: "[data-slot=sidebar]" };

/** Widen the sidebar by its rail, collapse it past its narrowest, and click it open again. */
export const sidebarResizeWithRail = defineScenario({
    of: Sidebar,
    interaction: viewInteraction,
    name: "resizeWithRail",
    description: t`Drag the rail to widen the sidebar, drag it past its narrowest to collapse it, and click it open.`,
    from: sidebarNotebooks,
    parameters: {},
    when: [
        { pointerMove: rail, position: { x: 8, y: 200 } },
        { pointerDown: {} },
        { pointerMove: rail, position: { x: 108, y: 200 } },
        { pointerUp: {}, then: [
                { attribute: "data-open", of: sidebar, is: "" },
            ] },
        { pointerMove: rail, position: { x: 8, y: 200 } },
        { pointerDown: {} },
        { pointerMove: rail, position: { x: -400, y: 200 } },
        { pointerUp: {}, then: [
                { attribute: "data-closed", of: sidebar, is: "" },
            ] },
        { click: rail, then: [
                { attribute: "data-open", of: sidebar, is: "" },
            ] },
    ],
});
