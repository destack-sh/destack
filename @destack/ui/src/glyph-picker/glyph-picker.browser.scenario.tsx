import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ProjectPicker } from "./glyph-picker.scenario.tsx";
import { GlyphPicker } from "./glyph-picker.tsx";

/** A small square image, as a person drops one. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** Drop an image on the upload tab. */
const DROP = [
    { click: { role: "tab", name: "Upload" } },
    {
        drop: { css: "[data-slot=dropzone]" },
        files: [{ name: "rocket.png", type: "image/png", base64: SQUARE }],
    },
] as const;

/** Drop an image on the upload tab, which shows it on its way. */
export const glyphPickerUploadSending = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "uploadSending",
    parameters: {},
    render: () => <ProjectPicker status="sending" />,
    when: [...DROP],
    then: [{ count: { text: "rocket.png" }, is: 1 }],
});

/** Drop an image on the upload tab, which shows why it was not sent. */
export const glyphPickerUploadFailed = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "uploadFailed",
    parameters: {},
    render: () => <ProjectPicker status="failed" />,
    when: [...DROP],
    then: [{ count: { text: "Connection lost" }, is: 1 }],
});
