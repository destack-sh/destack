import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { dropzoneForm, dropzonePage, dropzonePhotos } from "./dropzone.scenario.tsx";
import { Dropzone } from "./dropzone.tsx";

/** A small square image, as a person drags one from the desktop. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** The photo a person drags. */
const PHOTO = [{ name: "beach.png", type: "image/png", base64: SQUARE }];

/** Hold a photo over the zone, which shows where it lands. */
export const dropzoneHoldPhoto = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "holdPhoto",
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

/** Hold a photo anywhere over a page that takes files, which shows the whole page takes it. */
export const dropzoneHoldPage = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "holdPage",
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

/** Hold a photo beside the zone, which shows quietly where it may go. */
export const dropzoneHoldNear = defineScenario({
    of: Dropzone,
    interaction: viewInteraction,
    name: "holdNear",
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
