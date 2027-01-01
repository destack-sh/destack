import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { TextEditorGroup } from "../text-editor/group.tsx";
import { text } from "@destack/theme/text";
import { color, icon, radius, space, stroke, width } from "@destack/theme/tokens.stylex";
import { bar, margin } from "../shell/bands.stylex.ts";
import { createSignal, type JSX, omit } from "@destack/view";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { field } from "@destack/object";
import { t } from "@destack/locale";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ANCHOR_SCROLLER, AnchorContext, useEntryScroll } from "../scroll-area/anchor.ts";
import { ScrollerContext } from "../scroll-area/scroller.ts";
import { createScrollLine, scrollLine } from "../position/index.ts";
import { bleed } from "./bleed.stylex.ts";
import { icons } from "../icon/icons.stylex.ts";

/** The widths of a page's column. */
const PAGE_WIDTHS = {
    page: {
        title: t.context("option")`Page`,
        description: t`As wide as body text reads well.`,
    },
    wide: {
        title: t.context("option")`Wide`,
        description: t`As wide as the window.`,
    },
    form: {
        title: t.context("option")`Form`,
        description: t`As wide as a row of a description beside its control.`,
    },
};

/** The room above a page's content: a document's, or a list's under a bar. */
const PAGE_MARGINS = {
    page: {
        title: t.context("option")`Page`,
        description: t`As much as a document leaves above its title.`,
    },
    list: {
        title: t.context("option")`List`,
        description: t`As little as a list leaves under a bar.`,
    },
};

/** The properties people change in a page's controls and inspector. */
const PAGE_MAIN_PROPERTIES = {
    width: field
        .enum(PAGE_WIDTHS)
        .labeled(t.context("label")`width`)
        .described(t`How wide the page's column runs.`)
        .default("page"),
    margin: field
        .enum(PAGE_MARGINS)
        .labeled(t.context("label")`margin`)
        .described(t`How much room stays above the page's content.`)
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
        // stop short of a heading a person jumps to
        scrollPaddingBlockStart: space[5],
        paddingBlock: margin.block,
        [bleed.margin]: { default: margin.touch, [media.hover]: margin.hover },
        paddingInline: bleed.margin,
        containerType: "inline-size",
    },
    // start as close to a bar as a list's rows
    list: { paddingBlockStart: space[2] },
    // centre the column beside the aside at a readable width, with gaps between its children
    //  as tall as the page, so an empty state stands in its middle
    column: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[5],
        width: "100%",
        maxWidth: width.page,
        marginInline: "auto",
        [bleed.gutter]: `calc(max(0px, (100cqw - ${width.page}) / 2) + ${bleed.margin})`,
    },
    // widen past the column to the main content's edges, keeping the column's edges as the inset
    bleed: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        marginInline: `calc(-1 * ${bleed.gutter})`,
        [bleed.inset]: bleed.gutter,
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
        paddingBlock: margin.block,
        paddingInline: bar.inset,
        // draw the column's edge, as a sidebar draws its own
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    // widen the column to the window
    wide: {
        maxWidth: "none",
        [bleed.gutter]: bleed.margin,
    },
    // narrow the column to a form's rows
    form: {
        maxWidth: width.form,
        [bleed.gutter]: `calc(max(0px, (100cqw - ${width.form}) / 2) + ${bleed.margin})`,
    },
    // stack the cover, icon, title and description, with the controls at the start
    header: {
        display: "grid",
        justifyItems: "start",
        gap: space[2],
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
    // keep the icon at its own size, as a grid would stretch it, its icons at a page icon's size
    icon: {
        [icons.size]: icon.xl,
        display: "flex",
        justifySelf: "start",
    },
    // stretch the title and description to the header's width
    title: {
        justifySelf: "stretch",
        margin: 0,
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

/** Render a page's document as a centred, scrolling column of page or form width. */
export const PageMain = defineComponent({
    name: "pageMain",
    properties: PAGE_MAIN_PROPERTIES,
    render(
        properties: RenderProperties<
            PageElementProperties<HTMLDivElement>,
            typeof PAGE_MAIN_PROPERTIES
        >,
    ): JSX.Element {
        // share the scrolling element with the lists inside
        const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const rest = omit(properties, "width", "margin");

        // keep where the page is scrolled to in its entry
        const reveals = useEntryScroll(scroller);

        return (
            <div
                data-slot="page-main"
                {...{ [ANCHOR_SCROLLER]: "" }}
                ref={[setScroller, createScrollLine()]}
                {...style.attrs(
                    styles.main,
                    scrollLine.start,
                    properties.margin === "list" && styles.list,
                )}
            >
                <ScrollerContext value={scroller}>
                    <AnchorContext value={reveals}>
                        {/* Text editors: one group per page */}
                        <TextEditorGroup>
                            {renderElement(
                                "div",
                                "page-column",
                                rest,
                                () => [
                                    styles.column,
                                    properties.width === "form" && styles.form,
                                    properties.width === "wide" && styles.wide,
                                ],
                                {
                                    get "data-width"() {
                                        return properties.width;
                                    },
                                },
                            )}
                        </TextEditorGroup>
                    </AnchorContext>
                </ScrollerContext>
            </div>
        );
    },
});

/** The properties of a page's document, the native element's attributes included. */
export type PageMainProperties = ComponentProperties<typeof PageMain>;

/** Render full-bleed content, such as a board, across the page's width, in line with its column. */
export function PageBleed(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-bleed", properties, styles.bleed);
}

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
    return renderElement("h1", "page-title", properties, [text.title, styles.title]);
}

/** Render what a page is about, under its title. */
export function PageDescription(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-description", properties, styles.description);
}
