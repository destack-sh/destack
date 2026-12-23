import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { type JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { endMarker } from "./marker.stylex.ts";

/** The words of a value, which hide before the value does. */
const LABEL = "[data-slot=object-list-item-label]";

/** The second value of a row and later ones. */
const SECOND = ":nth-child(n+3)";

/** The third value of a row and later ones. */
const THIRD = ":nth-child(n+4)";

/** The fourth value of a row and later ones. */
const FOURTH = ":nth-child(n+5)";

/** The fifth value of a row and later ones. */
const FIFTH = ":nth-child(n+6)";

/**
 * The list width under which the second value loses its words.
 *
 * A row uses 12 rem for its title, 14 rem for its insets, icons, key and first value,
 * and 6 rem for each value with words.
 */
const SECOND_WORDS = "@container object-list (28rem < width <= 32rem)";

/** The list width under which the third value loses its words, 6 rem wider. */
const THIRD_WORDS = "@container object-list (28rem < width <= 38rem)";

/** The list width under which the fourth value loses its words, 6 rem wider. */
const FOURTH_WORDS = "@container object-list (28rem < width <= 44rem)";

/** The list width at which the fifth value loses its label. */
const FIFTH_WORDS = "@container object-list (28rem < width <= 50rem)";

/** The list width at which values move below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The list width at which the fourth value hides. */
const FOURTH_ICON = "@container object-list (28rem < width <= 30rem)";

/** The list width at which the fifth value hides. */
const FIFTH_ICON = "@container object-list (28rem < width <= 32rem)";

/** The clip that leaves nothing of an element to see. */
const HIDDEN = "inset(50%)";

/** The styles of a row's title and values. */
const styles = style.create({
    // wrap the values below the title
    content: {
        display: { default: "contents", [STACKED]: "flex" },
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[3],
        flexGrow: 1,
        minWidth: 0,
        paddingBlock: space[2],
    },
    // give way after the title has shrunk to its least width
    end: {
        display: {
            default: "inline-flex",
            [THIRD]: { default: null, [STACKED]: "none" },
            [FOURTH]: { default: null, [FOURTH_ICON]: "none" },
            [FIFTH]: { default: null, [FIFTH_ICON]: "none" },
            // hide a value of words alone where its words would
            [`${SECOND}:not(:has(${LABEL}))`]: { default: null, [SECOND_WORDS]: "none" },
            [`${THIRD}:not(:has(${LABEL}))`]: { default: null, [THIRD_WORDS]: "none" },
            [`${FOURTH}:not(:has(${LABEL}))`]: { default: null, [FOURTH_WORDS]: "none" },
            [`${FIFTH}:not(:has(${LABEL}))`]: { default: null, [FIFTH_WORDS]: "none" },
        },
        // ignore taps on the second line
        pointerEvents: {
            default: null,
            [media.pointerCoarse]: { default: null, [STACKED]: "none" },
        },
        alignItems: "center",
        gap: space[1],
        position: "relative",
        flexShrink: 1,
        minWidth: 0,
        overflow: "hidden",
        // align the button's label with the title
        marginInlineStart: {
            default: null,
            ":has(button)": { default: null, [STACKED]: `calc(-1 * ${space.controlSm})` },
        },
        color: color.mutedForeground,
    },
    // clip the words where they hide, which assistive technology still reads
    label: {
        position: {
            default: null,
            [style.when.ancestor(SECOND, endMarker)]: { default: null, [SECOND_WORDS]: "absolute" },
            [style.when.ancestor(THIRD, endMarker)]: { default: null, [THIRD_WORDS]: "absolute" },
            [style.when.ancestor(FOURTH, endMarker)]: { default: null, [FOURTH_WORDS]: "absolute" },
            [style.when.ancestor(FIFTH, endMarker)]: { default: null, [FIFTH_WORDS]: "absolute" },
        },
        clipPath: {
            default: null,
            [style.when.ancestor(SECOND, endMarker)]: { default: null, [SECOND_WORDS]: HIDDEN },
            [style.when.ancestor(THIRD, endMarker)]: { default: null, [THIRD_WORDS]: HIDDEN },
            [style.when.ancestor(FOURTH, endMarker)]: { default: null, [FOURTH_WORDS]: HIDDEN },
            [style.when.ancestor(FIFTH, endMarker)]: { default: null, [FIFTH_WORDS]: HIDDEN },
        },
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** Render a row's title and values. */
export function ObjectListItemContent(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-content", properties, styles.content);
}

/** Render one value of a row. */
export function ObjectListItemEnd(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-end", properties, [
        endMarker,
        text.xs,
        styles.end,
    ]);
}

/** Render the words of a value beside its icon, which a narrow list hides. */
export function ObjectListItemLabel(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-label", properties, styles.label);
}
