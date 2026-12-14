import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, stroke, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a link in running text: underlined, the line darker under the pointer. */
const styles = style.create({
    link: {
        color: color.foreground,
        fontWeight: weight.medium,
        textDecorationLine: "underline",
        textDecorationColor: {
            default: color.border,
            ":hover": { default: null, [media.hover]: "currentColor" },
        },
        textDecorationThickness: stroke.border,
        textUnderlineOffset: "0.2em",
        borderRadius: radius[1],
    },
});

/** Render a link in running text, such as "Create your Destack" under a heading. */
export function Link(
    properties: ElementProperties & JSX.AnchorHTMLAttributes<HTMLAnchorElement>,
): JSX.Element {
    return renderElement("a", "link", properties, [state.focus, styles.link]);
}
