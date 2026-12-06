import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, size, space, stroke } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { barMarker } from "./marker.stylex.ts";

/** The styles of a view's bar and its parts. */
const styles = style.create({
    // stand under the header, as high as a control, its tabs at the start and its actions at the end
    bar: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        minWidth: 0,
        blockSize: size[3],
        paddingInline: space[2],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    // end the bar, its filter field giving way first in a narrow bar
    actions: {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        marginInlineStart: "auto",
        gap: space[1],
    },
});

/** The properties of a view bar's part, its native element's attributes included. */
export type ViewBarElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the bar atop a view: its saved views, then how the person narrows and arranges it. */
export function ViewBar(properties: ViewBarElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "view-bar", properties, [barMarker, text.sm, styles.bar]);
}

/** Render the actions at a view bar's end, such as the filter field, filter, display and create. */
export function ViewBarActions(properties: ViewBarElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "view-bar-actions", properties, styles.actions);
}
