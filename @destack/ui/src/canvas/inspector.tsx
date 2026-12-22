import { type JSX } from "@destack/view";
import { relay } from "@destack/view/frame";
import { ActionButton, ActionChoiceButtons } from "../action/index.ts";
import { InspectorActions } from "../inspector/index.ts";
import {
    alignShapes,
    arrangeShapes,
    distributeShapes,
    flipShapes,
    groupShapes,
    tidyShapes,
    ungroupShapes,
} from "./action.ts";

/** The shapes a canvas's actions in an inspector run on. */
export interface CanvasActionsProperties {
    /** How many shapes the person selected. */
    readonly count: number;
    /** Whether a group is among them. */
    readonly isGrouped: boolean;
    /** The inspector's groups, whose buttons run on the canvas beside the panel. */
    readonly children: JSX.Element;
}

/** Run the actions of the buttons inside on the canvas beside the panel. */
export function CanvasActions(properties: CanvasActionsProperties): JSX.Element {
    // run each where enough shapes are selected
    const relays = [
        relay(alignShapes, () => properties.count > 1),
        relay(distributeShapes, () => properties.count > 2),
        relay(tidyShapes, () => properties.count > 1),
        relay(groupShapes, () => properties.count > 1),
        relay(ungroupShapes, () => properties.isGrouped),
        relay(arrangeShapes),
        relay(flipShapes),
    ];

    return (
        <div data-slot="canvas-actions" ref={relays}>
            {properties.children}
        </div>
    );
}

/** Render the buttons aligning the selected shapes, by their sides and by their tops. */
export function CanvasAlignActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={alignShapes} />
        </InspectorActions>
    );
}

/** Render the buttons mirroring the selected shapes. */
export function CanvasFlipActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={flipShapes} />
        </InspectorActions>
    );
}

/** Render the buttons spreading out the selected shapes. */
export function CanvasDistributeActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={distributeShapes} />
            <ActionButton action={tidyShapes} variant="ghost" size="sm" isIconOnly />
        </InspectorActions>
    );
}

/** Render the buttons ordering and grouping the selected shapes. */
export function CanvasOrderActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={arrangeShapes} />
            <ActionButton action={groupShapes} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={ungroupShapes} variant="ghost" size="sm" isIconOnly />
        </InspectorActions>
    );
}
