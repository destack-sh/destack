import { type JSX } from "@destack/view";
import { ActionButton, ActionChoiceButtons } from "../action/index.ts";
import { InspectorActions } from "../inspector/index.ts";
import { alignShapes, distributeShapes, swapShapeSides } from "./action.ts";

/** Render the buttons lining up and spreading out several selected shapes. */
export function CanvasAlignActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={alignShapes} />
            <ActionChoiceButtons action={distributeShapes} />
        </InspectorActions>
    );
}

/** Render the button swapping the width and height of the selected shapes. */
export function CanvasSwapAction(): JSX.Element {
    return <ActionButton action={swapShapeSides} variant="secondary" size="sm" isIconOnly />;
}
