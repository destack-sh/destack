import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { dropzoneForm, dropzonePage, dropzonePhotos } from "./dropzone.scenario.tsx";
import { Dropzone } from "./dropzone.tsx";

/** A small square image, as a person drags one from the desktop. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** The photo a person drags. */
const PHOTO = [{ name: "beach.png", type: "image/png", base64: SQUARE }];

/** Drag a photo over the zone, which fills it. */
export const dropzoneDragPhoto = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "dragPhoto",
    from: dropzonePhotos,
    parameters: {},
    when: [
        {
            dragOver: { css: "[data-slot=dropzone]" },
            files: PHOTO,
            then: [
                { visible: { css: "[data-slot=dropzone-overlay]" }, is: true },
                { attribute: "data-dragging", of: { css: "[data-slot=dropzone]" }, is: "" },
            ],
        },
    ],
});

/** Drag a photo over a page that takes files, which covers the page. */
export const dropzoneDragPage = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "dragPage",
    from: dropzonePage,
    parameters: {},
    when: [
        {
            dragOver: { role: "button", name: "Choose a folder" },
            files: PHOTO,
            then: [{ visible: { css: "[data-slot=dropzone-overlay]" }, is: true }],
        },
    ],
});

/** Drag a photo beside the zone, which rings it. */
export const dropzoneDragNear = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "dragNear",
    from: dropzoneForm,
    parameters: {},
    when: [
        {
            dragOver: { role: "button", name: "Send" },
            files: PHOTO,
            then: [{ attribute: "data-near", of: { css: "[data-slot=dropzone]" }, is: "" }],
        },
    ],
});
