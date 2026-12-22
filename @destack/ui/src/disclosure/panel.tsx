import * as style from "@destack/style";
import { motion, stroke } from "@destack/theme/tokens.stylex";
import { transitionProperty } from "@destack/theme/motion.stylex";
import type { JSX } from "@destack/view";

/** The styles of a native disclosure whose panel grows and shrinks. */
export const disclosure = style.create({
    root: {
        "::details-content": {
            display: "grid",
            gridTemplateRows: { default: "0fr", ":is([open])": "1fr" },
            transitionProperty: transitionProperty.disclosure,
            transitionDuration: {
                default: `calc(${motion.durationShort} * 2 / 3)`,
                ":is([open])": motion.durationShort,
            },
            transitionTimingFunction: motion.easingStandard,
            transitionBehavior: "allow-discrete",
        },
    },
    panel: {
        minWidth: 0,
        minHeight: 0,
        // clip the rows, with room at the sides for a chosen swatch's ring
        overflow: "clip",
        overflowClipMargin: `calc(${stroke.ring} + ${stroke.border})`,
        paddingInline: `calc(2 * ${stroke.ring})`,
        marginInline: `calc(-2 * ${stroke.ring})`,
    },
});

/** Render what a native disclosure shows, in a row that grows and shrinks. */
export function DisclosurePanel(properties: {
    /** The content, whose spacing the row includes. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <div {...style.attrs(disclosure.panel)}>{properties.children}</div>;
}
