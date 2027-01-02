import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { TextEditorGroup } from "../text-editor/group.tsx";
import { text } from "@destack/theme/text";
import { color, icon, radius, space, stroke, width } from "@destack/theme/tokens.stylex";
import { bar, pane } from "../shell/bands.stylex.ts";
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
import { blockMargin } from "./margin.ts";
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

/** The room around a page's content. */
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

/** A page beside the list it was opened from. */
const BESIDE = ":is([data-slot=peek-panel] *)";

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
        // scroll down only, past the editors and rows that reach into the margin
        overflowX: "hidden",
        overflowY: "auto",
        // leave room above a linked heading
        scrollPaddingBlockStart: space[5],
        // start level with the list beside it
        paddingBlockStart: { default: bleed.block, [BESIDE]: space[2] },
        paddingBlockEnd: bleed.block,
        // align with the bar beside a list
        [bleed.margin]: {
            default: bar.inset,
            [pane.medium]: { default: space[6], [BESIDE]: bar.inset },
            [pane.wide]: { default: space[6], [BESIDE]: bar.inset },
            [media.hover]: { default: space[6], [BESIDE]: bar.inset },
        },
        paddingInline: bleed.margin,
        containerType: "inline-size",
    },
    // align the rows with object lists
    list: {
        paddingBlockStart: space[2],
        [bleed.margin]: `calc(${bar.inset} - ${space.rowInset})`,
    },
    // center the column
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
    // widen to the edges of the page
    bleed: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        marginInline: `calc(-1 * ${bleed.gutter})`,
        [bleed.inset]: bleed.gutter,
    },
    // place the aside beside the column
    aside: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
        flexShrink: 0,
        boxSizing: "border-box",
        width: width.inspector,
        overflow: "auto",
        paddingBlock: bleed.block,
        paddingInline: bar.inset,
        // draw the edge
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    // widen the column to the page
    wide: {
        maxWidth: "none",
        [bleed.gutter]: bleed.margin,
    },
    // narrow the column to a form
    form: {
        maxWidth: width.form,
        [bleed.gutter]: `calc(max(0px, (100cqw - ${width.form}) / 2) + ${bleed.margin})`,
    },
    // stack the parts of the header
    header: {
        display: "grid",
        justifyItems: "start",
        gap: space[2],
    },
    // fill the width with the banner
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
    // enlarge the icon
    icon: {
        [icons.size]: icon.xl,
        display: "flex",
        justifySelf: "start",
    },
    // fill the width with the text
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

/** Render a page's main content and aside. */
export function Page(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page", properties, styles.page);
}

/** Render a page's main content as a scrolling column. */
export const PageMain = defineComponent({
    name: "pageMain",
    properties: PAGE_MAIN_PROPERTIES,
    render(
        properties: RenderProperties<
            PageElementProperties<HTMLDivElement>,
            typeof PAGE_MAIN_PROPERTIES
        >,
    ): JSX.Element {
        // share the scrolling element
        const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const rest = omit(properties, "width", "margin");

        // restore the scroll position
        const reveals = useEntryScroll(scroller);

        return (
            <div
                data-slot="page-main"
                {...{ [ANCHOR_SCROLLER]: "" }}
                ref={[setScroller, createScrollLine()]}
                {...style.attrs(
                    blockMargin.pane,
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

/** Render content across the whole page, such as a board. */
export function PageBleed(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-bleed", properties, styles.bleed);
}

/** Render a column beside a page's main content. */
export function PageAside(properties: PageElementProperties): JSX.Element {
    return renderElement("aside", "page-aside", properties, [blockMargin.pane, styles.aside]);
}

/** Render a page's cover, icon, title and description. */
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

/** Render a page's title as the top heading. */
export function PageTitle(properties: PageElementProperties<HTMLHeadingElement>): JSX.Element {
    return renderElement("h1", "page-title", properties, [text.title, styles.title]);
}

/** Render a page's description. */
export function PageDescription(properties: PageElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "page-description", properties, styles.description);
}
