import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { resizablePanelGroupInboxSplit } from "./resizable.example.tsx";
import { ResizablePanelGroup } from "./resizable.tsx";

/** The splitter after the inbox. */
const splitter = { role: "separator", name: "Resize the inbox" } as const;

/** The group, which stays while its splitter moves. */
const group = { css: "[data-slot=resizable-panel-group]" };

/** Move a splitter to pixel limits: 240 and 480 pixels of an 800 pixel group. */
export const resizablePanelGroupMoveToPixelLimits = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "moveToPixelLimits",
    description: t`Move a splitter with Home and End to its panel's limits in pixels.`,
    from: resizablePanelGroupInboxSplit,
    parameters: {},
    when: [
        { focus: splitter, then: [
                { attribute: "aria-valuemin", of: splitter, is: "30" },
            ] },
        { press: "Home", then: [
                { attribute: "aria-valuenow", of: splitter, is: "30" },
            ] },
        { press: "End", then: [
                { attribute: "aria-valuenow", of: splitter, is: "60" },
            ] },
    ],
});

/** Drag a splitter from beside its line. */
export const resizablePanelGroupDragBeside = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "dragBeside",
    description: t`Drag a splitter from a few pixels beside its line.`,
    from: resizablePanelGroupInboxSplit,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        { pointerMove: group, position: { x: 324, y: 100 } },
        { pointerDown: {} },
        { pointerMove: group, position: { x: 404, y: 100 } },
        { pointerUp: {}, then: [
                { attribute: "aria-valuenow", of: splitter, is: "50" },
            ] },
    ],
});

/** Drag a splitter right to left. */
export const resizablePanelGroupDragRightToLeft = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "dragRightToLeft",
    description: t`Drag a splitter to the left to widen the panel at the right.`,
    from: resizablePanelGroupInboxSplit,
    globals: { locale: "ar-EG" },
    parameters: {},
    when: [
        { pointerMove: group, position: { x: 476, y: 100 } },
        { pointerDown: {} },
        { pointerMove: group, position: { x: 396, y: 100 } },
        { pointerUp: {}, then: [
                { attribute: "aria-valuenow", of: splitter, is: "50" },
            ] },
    ],
});
