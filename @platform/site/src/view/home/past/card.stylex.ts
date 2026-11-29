import * as style from "@destack/style";

/** The values a figure passes down to the cards and bands inside it. */
export const cardVariables = style.defineVars({
    /** The opacity of the cards' registration marks, one while the figure is open. */
    marks: "0",
    /** The delay before a band's cards fall into place. */
    cascade: "0ms",
    /** The opacity of a card's ink. */
    ink: "1",
    /** The duration of a card's ink fade. */
    inkTime: "0ms",
    /** The delay before a card's ink fades. */
    inkDelay: "0ms",
});
