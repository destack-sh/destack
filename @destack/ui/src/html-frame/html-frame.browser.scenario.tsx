import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { HtmlFrame } from "./html-frame.tsx";
import {
    htmlFrameAttached,
    htmlFrameHostile,
    htmlFrameIllustrated,
    htmlFrameNewsletter,
    htmlFrameTall,
    htmlFrameWide,
} from "./html-frame.scenario.tsx";

/** The frame. */
const FRAME = { css: "iframe" } as const;

/** The height of the hostile text while none of its attacks works. */
const HEIGHT = { style: "height", of: FRAME, is: "210px" } as const;

/** Block the remote picture of a newsletter, and offer the picture. */
export const htmlFrameBlockPictures = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "blockPictures",
    from: htmlFrameNewsletter,
    parameters: {},
    when: [{ wait: 300, then: [{ count: { role: "button", name: "Show pictures" }, is: 1 }] }],
});

/** Offer no pictures where the email's files are the only ones. */
export const htmlFrameSkipAttached = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "skipAttached",
    from: htmlFrameAttached,
    parameters: {},
    when: [
        {
            wait: 300,
            then: [{ count: { role: "button", name: "Show pictures" }, is: 0 }],
        },
    ],
});

/** Show the picture of a file at full height. */
export const htmlFrameShowAttached = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "showAttached",
    from: htmlFrameIllustrated,
    parameters: {},
    when: [{ wait: 1000, then: [{ style: "height", of: FRAME, is: "50px" }] }],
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

/** Fit a text sized by its window's height, once and for all. */
export const htmlFrameEndGrowth = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "endGrowth",
    from: htmlFrameTall,
    parameters: {},
    when: [{ wait: 1000, then: [{ style: "height", of: FRAME, is: "150px" }] }],
});

/** Scale a text twice as wide as its frame to half its height. */
export const htmlFrameScale = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "scale",
    from: htmlFrameWide,
    parameters: {},
    when: [{ wait: 1000, then: [{ style: "height", of: FRAME, is: "100px" }] }],
});

/** Show a newsletter on a phone. */
export const htmlFramePhone = defineScenario({
    of: HtmlFrame,
    interaction: viewInteraction,
    name: "phone",
    globals: { device: "phone" },
    from: htmlFrameNewsletter,
    parameters: {},
    when: [{ wait: 300, then: [{ count: { role: "button", name: "Show pictures" }, is: 1 }] }],
});
