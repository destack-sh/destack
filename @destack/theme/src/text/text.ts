// generate with `bun run generate` from tokens.json

import * as style from "@destack/style";

/** Text styles after Tailwind's type scale, scaled by the person's text size. */
export const text = style.create({
    /** Meta text, such as badges, shortcuts, counts and group labels. */
    xs: {
        fontFamily: "var(--destack-text-xs-font-family)",
        fontSize: "var(--destack-text-xs-font-size)",
        fontWeight: "var(--destack-text-xs-font-weight)",
        lineHeight: "var(--destack-text-xs-line-height)",
        letterSpacing: "var(--destack-text-xs-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-xs-font-size-adjust)",
    },
    /** Content text, the default in controls, lists and fields. */
    sm: {
        fontFamily: "var(--destack-text-sm-font-family)",
        fontSize: "var(--destack-text-sm-font-size)",
        fontWeight: "var(--destack-text-sm-font-weight)",
        lineHeight: "var(--destack-text-sm-line-height)",
        letterSpacing: "var(--destack-text-sm-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-sm-font-size-adjust)",
    },
    /** Base text, for reading. */
    base: {
        fontFamily: "var(--destack-text-base-font-family)",
        fontSize: "var(--destack-text-base-font-size)",
        fontWeight: "var(--destack-text-base-font-weight)",
        lineHeight: "var(--destack-text-base-line-height)",
        letterSpacing: "var(--destack-text-base-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-base-font-size-adjust)",
    },
    /** Large text, such as a dialog's title. */
    lg: {
        fontFamily: "var(--destack-text-lg-font-family)",
        fontSize: "var(--destack-text-lg-font-size)",
        fontWeight: "var(--destack-text-lg-font-weight)",
        lineHeight: "var(--destack-text-lg-line-height)",
        letterSpacing: "var(--destack-text-lg-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-lg-font-size-adjust)",
    },
    /** Extra large text. */
    xl: {
        fontFamily: "var(--destack-text-xl-font-family)",
        fontSize: "var(--destack-text-xl-font-size)",
        fontWeight: "var(--destack-text-xl-font-weight)",
        lineHeight: "var(--destack-text-xl-line-height)",
        letterSpacing: "var(--destack-text-xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-xl-font-size-adjust)",
    },
    /** Doubly extra large text. */
    "2xl": {
        fontFamily: "var(--destack-text-2xl-font-family)",
        fontSize: "var(--destack-text-2xl-font-size)",
        fontWeight: "var(--destack-text-2xl-font-weight)",
        lineHeight: "var(--destack-text-2xl-line-height)",
        letterSpacing: "var(--destack-text-2xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-2xl-font-size-adjust)",
    },
    /** Headings, such as a view's title. */
    "3xl": {
        fontFamily: "var(--destack-text-3xl-font-family)",
        fontSize: "var(--destack-text-3xl-font-size)",
        fontWeight: "var(--destack-text-3xl-font-weight)",
        lineHeight: "var(--destack-text-3xl-line-height)",
        letterSpacing: "var(--destack-text-3xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-3xl-font-size-adjust)",
    },
    /** Large headings. */
    "4xl": {
        fontFamily: "var(--destack-text-4xl-font-family)",
        fontSize: "var(--destack-text-4xl-font-size)",
        fontWeight: "var(--destack-text-4xl-font-weight)",
        lineHeight: "var(--destack-text-4xl-line-height)",
        letterSpacing: "var(--destack-text-4xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-4xl-font-size-adjust)",
    },
    /** Display text. */
    "5xl": {
        fontFamily: "var(--destack-text-5xl-font-family)",
        fontSize: "var(--destack-text-5xl-font-size)",
        fontWeight: "var(--destack-text-5xl-font-weight)",
        lineHeight: "var(--destack-text-5xl-line-height)",
        letterSpacing: "var(--destack-text-5xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-5xl-font-size-adjust)",
    },
    /** Display text. */
    "6xl": {
        fontFamily: "var(--destack-text-6xl-font-family)",
        fontSize: "var(--destack-text-6xl-font-size)",
        fontWeight: "var(--destack-text-6xl-font-weight)",
        lineHeight: "var(--destack-text-6xl-line-height)",
        letterSpacing: "var(--destack-text-6xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-6xl-font-size-adjust)",
    },
    /** Display text. */
    "7xl": {
        fontFamily: "var(--destack-text-7xl-font-family)",
        fontSize: "var(--destack-text-7xl-font-size)",
        fontWeight: "var(--destack-text-7xl-font-weight)",
        lineHeight: "var(--destack-text-7xl-line-height)",
        letterSpacing: "var(--destack-text-7xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-7xl-font-size-adjust)",
    },
    /** Display text. */
    "8xl": {
        fontFamily: "var(--destack-text-8xl-font-family)",
        fontSize: "var(--destack-text-8xl-font-size)",
        fontWeight: "var(--destack-text-8xl-font-weight)",
        lineHeight: "var(--destack-text-8xl-line-height)",
        letterSpacing: "var(--destack-text-8xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-8xl-font-size-adjust)",
    },
    /** Display text, the largest. */
    "9xl": {
        fontFamily: "var(--destack-text-9xl-font-family)",
        fontSize: "var(--destack-text-9xl-font-size)",
        fontWeight: "var(--destack-text-9xl-font-weight)",
        lineHeight: "var(--destack-text-9xl-line-height)",
        letterSpacing: "var(--destack-text-9xl-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-9xl-font-size-adjust)",
    },
    /** An object's own name, once per screen, in the display face. */
    title: {
        fontFamily: "var(--destack-text-title-font-family)",
        fontSize: "var(--destack-text-title-font-size)",
        fontWeight: "var(--destack-text-title-font-weight)",
        lineHeight: "var(--destack-text-title-line-height)",
        letterSpacing: "var(--destack-text-title-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-title-font-size-adjust)",
    },
    /** A document's first heading level. */
    heading1: {
        fontFamily: "var(--destack-text-heading1-font-family)",
        fontSize: "var(--destack-text-heading1-font-size)",
        fontWeight: "var(--destack-text-heading1-font-weight)",
        lineHeight: "var(--destack-text-heading1-line-height)",
        letterSpacing: "var(--destack-text-heading1-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-heading1-font-size-adjust)",
    },
    /** A document's second heading level. */
    heading2: {
        fontFamily: "var(--destack-text-heading2-font-family)",
        fontSize: "var(--destack-text-heading2-font-size)",
        fontWeight: "var(--destack-text-heading2-font-weight)",
        lineHeight: "var(--destack-text-heading2-line-height)",
        letterSpacing: "var(--destack-text-heading2-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-heading2-font-size-adjust)",
    },
    /** A document's third heading level. */
    heading3: {
        fontFamily: "var(--destack-text-heading3-font-family)",
        fontSize: "var(--destack-text-heading3-font-size)",
        fontWeight: "var(--destack-text-heading3-font-weight)",
        lineHeight: "var(--destack-text-heading3-line-height)",
        letterSpacing: "var(--destack-text-heading3-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-heading3-font-size-adjust)",
    },
    /** Chrome text, such as tabs, navigation rows, breadcrumbs and the status bar. */
    chrome: {
        fontFamily: "var(--destack-text-chrome-font-family)",
        fontSize: "var(--destack-text-chrome-font-size)",
        fontWeight: "var(--destack-text-chrome-font-weight)",
        lineHeight: "var(--destack-text-chrome-line-height)",
        letterSpacing: "var(--destack-text-chrome-letter-spacing)",
        fontSizeAdjust: "var(--destack-text-chrome-font-size-adjust)",
    },
});
