import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { barMarker } from "../view-bar/marker.stylex.ts";
import { CompactContext } from "../button/button.tsx";

/** The styles of a header and its parts. */
const styles = style.create({
    header: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        minWidth: 0,
        // stand as high as a large control, its first icon at the pane's inset as every bar's
        blockSize: size[3],
        // stand as the container whose width tells its actions to show only their icons
        containerType: "inline-size",
        containerName: "header",
        paddingInline: space[2],
        // end the top of a pane with a line, which a view bar under it draws instead
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
        borderBlockEndWidth: {
            default: stroke.border,
            [style.when.siblingAfter(":is(*)", barMarker)]: 0,
        },
    },
    // inset the text as a button insets its own, so it lines up with the glyphs of controls
    title: {
        minWidth: 0,
        margin: 0,
        paddingInline: space[2],
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.medium,
    },
    actions: {
        display: "flex",
        alignItems: "center",
        flexShrink: 0,
        marginInlineStart: "auto",
        gap: space[1],
    },
});

/** The properties of a header's part, its native element's attributes included. */
export type HeaderElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the bar atop a page or a pane: where the person is, then what they can do there. */
export function Header(properties: HeaderElementProperties): JSX.Element {
    return renderElement("header", "header", properties, [text.sm, styles.header]);
}

/** Render a header's title, cut short where it runs out of room. */
export function HeaderTitle(properties: HeaderElementProperties<HTMLHeadingElement>): JSX.Element {
    return renderElement("h2", "header-title", properties, styles.title);
}

/** Render the actions at a header's end, which show only their icons where the header is narrow. */
export function HeaderActions(properties: HeaderElementProperties<HTMLDivElement>): JSX.Element {
    return (
        <CompactContext value={true}>
            {renderElement("div", "header-actions", properties, styles.actions)}
        </CompactContext>
    );
}
