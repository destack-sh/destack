import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { HtmlFrame } from "./html-frame.tsx";
import { htmlFrameHostile, htmlFrameNewsletter, htmlFrameTall } from "./html-frame.scenario.tsx";

/** The frame. */
const FRAME = { css: "iframe" } as const;

/** The height of the hostile text while none of its attacks works. */
const HEIGHT = { style: "height", of: FRAME, is: "111px" } as const;

/** Hold back the remote picture of a newsletter, and say so. */
export const htmlFrameHoldPictures = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "holdPictures",
    from: htmlFrameNewsletter,
    parameters: {},
    when: [{ wait: 300, then: [{ count: { text: "Pictures are not loaded." }, is: 1 }] }],
});

/** Give the keyboard back to the page after a click, but not while text is selected. */
export const htmlFrameRelease = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "release",
    from: htmlFrameNewsletter,
    parameters: {},
    when: [
        // click beside the words
        { pointerMove: FRAME, position: { x: 300, y: 20 } },
        { pointerDown: {} },
        { pointerUp: {} },
        { wait: 300, then: [{ focused: {}, is: null }] },

        // select a part of the title
        { pointerMove: FRAME, position: { x: 80, y: 82 } },
        { pointerDown: {} },
        { pointerMove: FRAME, position: { x: 260, y: 82 } },
        { pointerUp: {} },
        { wait: 300, then: [{ focused: {}, is: "The autumn paper list" }] },
    ],
});

/** Run nothing of a hostile text, not on a click either, and set each link's tab and title. */
export const htmlFrameRefuse = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "refuse",
    from: htmlFrameHostile,
    parameters: {},
    when: [
        { wait: 1000, then: [HEIGHT] },

        // click the link of a script
        { pointerMove: FRAME, position: { x: 10, y: 10 } },
        { pointerDown: {} },
        { pointerUp: {}, then: [HEIGHT] },

        // send the form
        { pointerMove: FRAME, position: { x: 10, y: 75 } },
        { pointerDown: {} },
        { pointerUp: {} },
        { wait: 1000, then: [HEIGHT] },
    ],
});

/** End the growth of a text as tall as its window. */
export const htmlFrameEndGrowth = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "endGrowth",
    from: htmlFrameTall,
    parameters: {},
    when: [{ wait: 1000, then: [{ style: "height", of: FRAME, is: "49px" }] }],
});

/** Scale a newsletter down to a phone. */
export const htmlFramePhone = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "phone",
    globals: { device: "phone" },
    from: htmlFrameNewsletter,
    parameters: {},
    when: [{ wait: 300, then: [{ style: "height", of: FRAME, is: "131px" }] }],
});
