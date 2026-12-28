import { type JSX } from "@destack/view";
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
