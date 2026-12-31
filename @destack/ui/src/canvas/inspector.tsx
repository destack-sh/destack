import { type JSX } from "@destack/view";
import { ActionButton, ActionChoiceButtons, downloadItem } from "../action/index.ts";
import { InspectorActions } from "../inspector/index.ts";
import {
    alignShapes,
    cropPicture,
    distributeShapes,
    openPicture,
    replacePicture,
    resetPictureSize,
    swapShapeSides,
    uncropPictures,
} from "./action.ts";

/** Render the buttons lining up and spreading out several selected shapes. */
export function CanvasAlignActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={alignShapes} />
            <ActionChoiceButtons action={distributeShapes} />
        </InspectorActions>
    );
}

/** Render the buttons that change the selected pictures. */
export function CanvasPictureActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionButton action={cropPicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={uncropPictures} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={resetPictureSize} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={replacePicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={openPicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={downloadItem} variant="ghost" size="sm" isIconOnly />
        </InspectorActions>
    );
}

/** Render the button swapping the width and height of the selected shapes. */
export function CanvasSwapAction(): JSX.Element {
    return <ActionButton action={swapShapeSides} variant="secondary" size="sm" isIconOnly />;
}
