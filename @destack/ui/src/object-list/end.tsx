import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { type JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { endMarker } from "./marker.stylex.ts";

/** The words of a value, which hide before the value does. */
const LABEL = "[data-slot=object-list-item-label]";

/** The second value from the row's end and those before it, as the last always shows. */
const SECOND = ":nth-last-child(n+2)";

/** The third value from the row's end and those before it. */
const THIRD = ":nth-last-child(n+3)";

/** The fourth value from the row's end and those before it. */
const FOURTH = ":nth-last-child(n+4)";

/** The fifth value from the row's end and those before it. */
const FIFTH = ":nth-last-child(n+5)";

/**
 * The list width under which the second value loses its words.
 *
 * A row takes 12 rem for its title, 14 rem for its insets, leading icons, key and last value,
 * and 6 rem for each value with words.
 */
const SECOND_WORDS = "@container object-list (max-width: 32rem)";

/** The list width under which the third value loses its words, 6 rem wider. */
const THIRD_WORDS = "@container object-list (max-width: 38rem)";

/** The list width under which the fourth value loses its words, 6 rem wider. */
const FOURTH_WORDS = "@container object-list (max-width: 44rem)";

/** The list width under which the fifth value and those before it lose their words. */
const FIFTH_WORDS = "@container object-list (max-width: 50rem)";

/** The list width under which the second value hides, whose icon takes 2 rem with its gap. */
const SECOND_ICON = "@container object-list (max-width: 26rem)";

/** The list width under which the third value hides, 2 rem wider. */
const THIRD_ICON = "@container object-list (max-width: 28rem)";

/** The list width under which the fourth value hides, 2 rem wider. */
const FOURTH_ICON = "@container object-list (max-width: 30rem)";

/** The list width under which the fifth value and those before it hide. */
const FIFTH_ICON = "@container object-list (max-width: 32rem)";

/** The clip that leaves nothing of an element to see. */
const HIDDEN = "inset(50%)";

/** The styles of a value at a row's end. */
const styles = style.create({
    // give way after the title has shrunk to its least width
    end: {
        display: {
            default: "inline-flex",
            [SECOND]: { default: null, [SECOND_ICON]: "none" },
            [THIRD]: { default: null, [THIRD_ICON]: "none" },
            [FOURTH]: { default: null, [FOURTH_ICON]: "none" },
            [FIFTH]: { default: null, [FIFTH_ICON]: "none" },
            // hide a value of words alone where its words would
            [`${SECOND}:not(:has(${LABEL}))`]: { default: null, [SECOND_WORDS]: "none" },
            [`${THIRD}:not(:has(${LABEL}))`]: { default: null, [THIRD_WORDS]: "none" },
            [`${FOURTH}:not(:has(${LABEL}))`]: { default: null, [FOURTH_WORDS]: "none" },
            [`${FIFTH}:not(:has(${LABEL}))`]: { default: null, [FIFTH_WORDS]: "none" },
        },
        alignItems: "center",
        gap: space[1],
        position: "relative",
        flexShrink: 1,
        minWidth: 0,
        overflow: "hidden",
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

/** Render a value at a row's end, which gives way to the title: first its words, then all of it. */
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
