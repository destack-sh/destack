import { state } from "@destack/theme/state";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, motion, size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX, omit, useContext, useLocale } from "@destack/view";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker } from "../header/marker.stylex.ts";
import { OverflowContext, OverflowEntryContext, useOverflowEntry } from "../overflow/index.ts";
import { contentOr, type Render, renderElement } from "../render/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";

/** The shrink weight of a trail within a header: far below the header's actions' 10. */
const TRAIL_SHRINK = 0.01;

/** The styles of a breadcrumb and its elements. */
const styles = style.create({
    // shrink within a header once its actions hide
    breadcrumb: {
        flexShrink: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: TRAIL_SHRINK,
        },
        minWidth: { default: null, [style.when.ancestor("[data-slot=header]", headerMarker)]: 0 },
        overflow: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "hidden",
        },
    },
    // set its icons at the theme's size, the steps apart by the chevron's own margins
    list: {
        [icons.size]: icon.base,
        display: "flex",
        flexWrap: {
            default: "wrap",
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "nowrap",
        },
        alignItems: "center",
        columnGap: space[1],
        rowGap: space[2],
        color: color.mutedForeground,
        overflowWrap: "break-word",
    },
    // stand on one line where what does not fit hides
    line: {
        flexWrap: "nowrap",
        flexShrink: 0,
    },
    // shrink only the page within a header
    item: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        flexShrink: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: {
                default: 0,
                ":has(> [data-slot=breadcrumb-page])": 1,
            },
        },
        minWidth: { default: null, [style.when.ancestor("[data-slot=header]", headerMarker)]: 0 },
    },
    // step back as a small chevron between two steps
    separator: {
        [icons.size]: `calc(0.75 * ${icon.base})`,
        opacity: 0.6,
    },
    // center an icon beside a crumb's words, on one line within a header
    crumb: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        whiteSpace: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "nowrap",
        },
    },
    link: {
        color: { default: "inherit", ":hover": { default: null, [media.hover]: color.foreground } },
        transitionProperty: "color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // clip the page within a header
    page: {
        color: color.foreground,
        minWidth: { default: null, [style.when.ancestor("[data-slot=header]", headerMarker)]: 0 },
        overflow: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "hidden",
        },
    },
    ellipsis: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size[1],
        height: size[1],
    },
});

/** The properties of an element of a breadcrumb, the native element's attributes included. */
export type BreadcrumbElementProperties<Attributes> = Omit<Attributes, "class"> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** Render the navigation landmark of the trail of pages above the current one. */
export function Breadcrumb(
    properties: BreadcrumbElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    const locale = useLocale();

    return renderElement("nav", "breadcrumb", properties, styles.breadcrumb, {
        get "aria-label"() {
            return locale().render(t.context("title")`Breadcrumb`);
        },
    });
}

/** Render the ordered list of the trail. */
export function BreadcrumbList(
    properties: BreadcrumbElementProperties<JSX.OlHTMLAttributes<HTMLOListElement>>,
): JSX.Element {
    // stand on one line in an overflow
    const isLine = useContext(OverflowContext) !== null;

    return renderElement("ol", "breadcrumb-list", properties, [
        text.chrome,
        styles.list,
        isLine && styles.line,
    ]);
}

/** Render one step of the trail. */
export function BreadcrumbItem(
    properties: BreadcrumbElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    // hide in an overflow where it does not fit
    let element: HTMLElement | undefined;
    const entry = useOverflowEntry({ kind: "item", element: () => element });
    const around = useContext(OverflowEntryContext);

    return (
        <OverflowEntryContext value={entry ?? around}>
            {renderElement("li", "breadcrumb-item", properties, styles.item, {
                ref: (created) => {
                    element = created;
                },
            })}
        </OverflowEntryContext>
    );
}

/** The properties of the link to a page of a trail, the native anchor's attributes included. */
export type BreadcrumbLinkProperties = BreadcrumbElementProperties<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** Render another element with the link's attributes, the native anchor by default. */
    readonly render?: Render;
};

/** Render the link to a page of the trail. */
export function BreadcrumbLink(properties: BreadcrumbLinkProperties): JSX.Element {
    return renderElement("a", "breadcrumb-link", properties, [
        state.focus,
        styles.crumb,
        styles.link,
    ]);
}

/** Render the current page at the end of the trail. */
export function BreadcrumbPage(
    properties: BreadcrumbElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "breadcrumb-page", properties, [styles.crumb, styles.page], {
        "aria-current": "page",
    });
}

/** Render the mark between two steps, a chevron pointing along the text by default. */
export function BreadcrumbSeparator(
    properties: BreadcrumbElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    // point along the text
    const locale = useLocale();
    const rest = omit(properties, "children");

    // show only between two that show
    let element: HTMLElement | undefined;
    useOverflowEntry({ kind: "separator", element: () => element });

    return renderElement("li", "breadcrumb-separator", rest, [styles.item, styles.separator], {
        role: "presentation" as const,
        "aria-hidden": "true" as const,
        ref: [rest.ref, (created: HTMLElement) => (element = created)],
        get children() {
            return contentOr(properties, () => (
                <Icon icon={locale().direction === "rtl" ? "chevron-left" : "chevron-right"} />
            ));
        },
    });
}

/** Render the mark for steps left out of a long trail. */
export function BreadcrumbEllipsis(
    properties: BreadcrumbElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    const locale = useLocale();

    return renderElement("span", "breadcrumb-ellipsis", properties, styles.ellipsis, {
        get children() {
            return (
                <>
                    <Icon icon="ellipsis" />
                    <span {...style.attrs(visuallyHiddenStyle())}>
                        {locale().render(t.context("title")`More`)}
                    </span>
                </>
            );
        },
    });
}
