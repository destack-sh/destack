import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { cropperPhoto, cropperProfile } from "./cropper.example.tsx";
import { Cropper } from "./cropper.tsx";

/** The frame around the part. */
const frame = { css: "[data-slot=cropper-selection]" };

/** Read the size of the part. */
const size = { attribute: "aria-description", of: frame } as const;

/** Resize a part by the keys, and turn the image. */
export const cropperResize = defineScenario({
    of: Cropper,
    interaction: viewInteraction,
    name: "resize",
    description: t`Resize a part by the keys, and turn the image.`,
    from: cropperPhoto,
    parameters: {},
    when: [
        { focus: frame, then: [{ ...size, is: "⁨200⁩ by ⁨120⁩ pixels" }] },
        { press: "Alt+Shift+ArrowRight", then: [{ ...size, is: "⁨236⁩ by ⁨120⁩ pixels" }] },
        {
            click: { role: "button", name: "Rotate right" },
            then: [{ ...size, is: "⁨120⁩ by ⁨236⁩ pixels" }],
        },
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
        { focus: frame, then: [{ ...size, is: "⁨360⁩ by ⁨360⁩ pixels" }] },
        { press: "+", then: [{ ...size, is: "⁨327⁩ by ⁨327⁩ pixels" }] },
        { press: "-" },
        { press: "-", then: [{ ...size, is: "⁨360⁩ by ⁨360⁩ pixels" }] },
    ],
});
