import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Cropper } from "./cropper.tsx";
import { cropperPhoto, cropperProfile } from "./cropper.scenario.tsx";

/** The frame around the part. */
const frame = { css: "[data-slot=cropper-selection]" };

/** Read the frame's size as its description says it, in pixels. */
function sized(width: number, height: number) {
    return {
        attribute: "aria-description",
        of: frame,
        is: `${String(width)} by ${String(height)} pixels`,
    };
}

/** Resize a part by the keys, and turn the image. */
export const cropperResize = defineScenario({
    of: Cropper,
    interaction: viewInteraction,
    name: "resize",
    description: t`Resize a part by the keys, and turn the image.`,
    from: cropperPhoto,
    parameters: {},
    when: [
        { focus: frame, then: [sized(200, 120)] },
        // widen the part by one step
        { press: "Alt+Shift+ArrowRight", then: [sized(236, 120)] },
        // turn the image, which turns the part with it
        { click: { role: "button", name: "Rotate right" }, then: [sized(120, 236)] },
    ],
});

/** Zoom a picture below its frame by the keys, as far as it goes. */
export const cropperZoom = defineScenario({
    of: Cropper,
    interaction: viewInteraction,
    name: "zoom",
    description: t`Zoom a picture below its frame by the keys, as far as it goes.`,
    from: cropperProfile,
    parameters: {},
    when: [
        { focus: frame, then: [sized(360, 360)] },
        // zoom in, which shows less of the picture
        { press: "+", then: [sized(327, 327)] },
        // zoom out to the picture's edge, and no further
        { press: "-", then: [sized(360, 360)] },
        { press: "-", then: [sized(360, 360)] },
    ],
});
