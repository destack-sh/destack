import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, weight, width } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, omit } from "@destack/view";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { field } from "@destack/object";
import { t } from "@destack/locale";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ScrollerContext } from "../scroll-area/scroller.ts";

/** The widths of a page's column. */
const PAGE_WIDTHS = {
    page: {
        title: t.context("option")`Page`,
        description: t`As wide as body text reads well.`,
    },
    form: {
        title: t.context("option")`Form`,
        description: t`As wide as a row of a description beside its control.`,
    },
};

/** The properties people change in a page's controls and inspector. */
const PAGE_MAIN_PROPERTIES = {
    width: field
        .enum(PAGE_WIDTHS)
        .labeled(t.context("label")`Width`)
        .described(t`How wide the page's column runs.`)
        .default("page"),
};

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
    // centre the column in the room the aside leaves, as wide as a line reads well, with gaps between its children
    column: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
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
    // narrow the column to a form's rows
    form: {
        maxWidth: width.form,
    },
    // stack the cover, icon, title and description, as a document's head does, its controls at the start
    header: {
        display: "grid",
        justifyItems: "start",
        gap: space[3],
    },
    // draw a banner as wide as the header, as tall as a third of the screen as documents do
    cover: {
        justifySelf: "stretch",
        display: "block",
        width: "100%",
        height: "30vh",
        objectFit: "cover",
        borderRadius: radius[3],
    },
    focus: (focus: number) => ({
        objectPosition: `center ${String(focus * 100)}%`,
    }),
    // keep the icon at its own size, as a grid would stretch it
    icon: {
        display: "flex",
        justifySelf: "start",
    },
    // run the title and description as wide as the header, which starts its other parts
    title: {
        justifySelf: "stretch",
        margin: 0,
        fontWeight: weight.semibold,
    },
    description: {
        justifySelf: "stretch",
        margin: 0,
        maxWidth: width.page,
        whiteSpace: "pre-wrap",
        color: color.mutedForeground,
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

/** Render a page's document: a centred column, as wide as a page or a form, that scrolls. */
export const PageMain = defineComponent({
    name: "pageMain",
    properties: PAGE_MAIN_PROPERTIES,
    render(
        properties: RenderProperties<
            PageElementProperties<HTMLDivElement>,
            typeof PAGE_MAIN_PROPERTIES
        >,
    ): JSX.Element {
        // share the scrolling element with the lists inside, which scroll with the page
        const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const rest = omit(properties, "width");

        return (
            <div data-slot="page-main" ref={setScroller} {...style.attrs(styles.main)}>
                <ScrollerContext value={scroller}>
                    {renderElement(
                        "div",
                        "page-column",
                        rest,
                        () => [styles.column, properties.width === "form" && styles.form],
                        {
                            get "data-width"() {
                                return properties.width;
                            },
                        },
                    )}
                </ScrollerContext>
            </div>
        );
    },
});

/** The properties of a page's document, the native element's attributes included. */
export type PageMainProperties = ComponentProperties<typeof PageMain>;

/** Render the column beside a page's main content, such as the properties of its object. */
export function PageAside(properties: PageElementProperties): JSX.Element {
    return renderElement("aside", "page-aside", properties, styles.aside);
}

/** Render a page's head: its cover, icon, title and description, in that order. */
export function PageHeader(properties: PageElementProperties): JSX.Element {
    return renderElement("header", "page-header", properties, styles.header);
}

/** The properties of a page's cover: its image and the point it centres on. */
export type PageCoverProperties = Omit<JSX.ImgHTMLAttributes<HTMLImageElement>, "class" | "src"> &
    ElementProperties & {
        /** The address of the image. */
        readonly source: string;
        /** The point the banner centres on, from 0 at the top to 1 at the bottom. */
        readonly focus: number;
    };

/** Render a page's cover, a banner of its image. */
export function PageCover(properties: PageCoverProperties): JSX.Element {
    const rest = omit(properties, "source", "focus");

    return renderElement(
        "img",
        "page-cover",
        rest,
        () => [styles.cover, styles.focus(properties.focus)],
        {
            get src() {
                return properties.source;
            },
            alt: "",
        },
    );
}

/** Render a page's icon, such as its object's glyph or the picker that changes it. */
export function PageIcon(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-icon", properties, styles.icon);
}

/** Render a page's title, its one top heading. */
export function PageTitle(properties: PageElementProperties<HTMLHeadingElement>): JSX.Element {
    return renderElement("h1", "page-title", properties, [text["2xl"], styles.title]);
}

/** Render what a page is about, under its title. */
export function PageDescription(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-description", properties, styles.description);
}
