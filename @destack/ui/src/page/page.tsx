import * as style from "@destack/style";
import { color, space, stroke, width } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a page and its parts. */
const styles = style.create({
    page: {
        display: "flex",
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
    },
    main: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minWidth: 0,
        overflow: "auto",
        paddingBlock: space[8],
        paddingInline: space[8],
    },
    // centre the column in the room the aside leaves, as wide as a line reads well
    column: {
        width: "100%",
        maxWidth: width.page,
        marginInline: "auto",
    },
    // start the aside's first heading level with the main column's title
    aside: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
        flexShrink: 0,
        boxSizing: "border-box",
        width: width.inspector,
        overflow: "auto",
        paddingBlock: space[8],
        paddingInline: space[5],
        // draw the column's edge, as a sidebar draws its own
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
});

/** The properties of a page's part, its native element's attributes included. */
export type PageElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the room below a page's header: its main content, then its aside. */
export function Page(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page", properties, styles.page);
}

/** Render a page's document, a centred column that scrolls on its own. */
export function PageMain(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return (
        <div data-slot="page-main" {...style.attrs(styles.main)}>
            {renderElement("div", "page-column", properties, styles.column)}
        </div>
    );
}

/** Render the column beside a page's main content, such as the properties of its object. */
export function PageAside(properties: PageElementProperties): JSX.Element {
    return renderElement("aside", "page-aside", properties, styles.aside);
}
