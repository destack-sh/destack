import * as style from "@destack/style";
import { font, weight } from "@destack/theme/tokens.stylex";
import { tracking, typeScale } from "./type.stylex";

/** The site's type roles: each sets face, size, weight and spacing, so text takes one role. */
export const typography = style.create({
    /** Definitions and page titles. */
    display: {
        fontFamily: font.display,
        fontSize: typeScale.display,
        fontWeight: weight.medium,
        letterSpacing: tracking.display,
        lineHeight: 1.1,
    },
    /** Prices, card titles and the phone menu's links. */
    title: {
        fontFamily: font.display,
        fontSize: typeScale.title,
        fontWeight: weight.medium,
        letterSpacing: tracking.display,
        lineHeight: 1.15,
    },
    /** The sentence under a definition, and page descriptions. */
    lead: {
        fontFamily: font.text,
        fontSize: typeScale.lead,
        fontWeight: weight.regular,
        lineHeight: 1.45,
    },
    /** Navigation, buttons and every other control's text. */
    control: {
        fontFamily: font.text,
        fontSize: typeScale.small,
        fontWeight: weight.medium,
        lineHeight: 1.25,
    },
    /** Small labels, such as figure numbers and column heads. */
    label: {
        fontFamily: font.text,
        fontSize: typeScale.label,
        fontWeight: weight.medium,
        lineHeight: 1.3,
    },
});
