import { state } from "@destack/theme/state";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, motion, radius, size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type Accessor, type JSX, omit, Show, useContext, useLocale } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker } from "../header/marker.stylex.ts";
import {
    Overflow,
    OverflowContext,
    type OverflowEntry,
    OverflowEntryContext,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
    useOverflowEntry,
} from "../overflow/index.ts";
import { contentOr, type Render, renderElement } from "../render/index.ts";

/** The shrink weight of a trail, a thousand times that of a header's actions. */
const TRAIL_SHRINK = 10_000_000;

/** The longest a trail's page grows, about six words. */
const PAGE_WIDTH = "40ch";

/** The share of a bar its page keeps before the actions fold, nearly half. */
const PAGE_SHARE = "45cqi";

/** The styles of a breadcrumb and its elements. */
const styles = style.create({
    // stand the trail in a header's row
    breadcrumb: {
        display: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "contents",
        },
    },
    // give up room before a header's actions
    overflow: {
        flexShrink: TRAIL_SHRINK,
    },
    // set its icons at the theme's size, the steps apart by the chevron's own margins
    list: {
        [icons.size]: icon.base,
        display: "flex",
        alignItems: "center",
        columnGap: space[1],
        minWidth: 0,
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
    // shorten only the page, to its first words
    item: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        flexShrink: { default: 0, ":has(> [data-slot=breadcrumb-page])": 1 },
        minWidth: {
            default: 0,
            ":has(> [data-slot=breadcrumb-page])": style.firstThatWorks(
                `calc-size(max-content, min(size, max(2 * ${size[4]}, ${PAGE_SHARE})))`,
                `calc(2 * ${size[4]})`,
            ),
        },
    },
    // step back as a small chevron between two steps
    separator: {
        [icons.size]: `calc(0.75 * ${icon.base})`,
        opacity: 0.6,
    },
    // keep its room beside a back arrow, as its size decides which steps fit
    unseen: {
        visibility: "hidden",
    },
    // stand as close to the separators as a crumb
    ellipsis: {
        marginInline: `calc(-1 * ${space[1]})`,
    },
    // center an icon beside a crumb's words
    crumb: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
    },
    // fill a step under the pointer, past its words into the gaps beside it
    link: {
        paddingInline: space[1],
        marginInline: `calc(-1 * ${space[1]})`,
        borderRadius: radius[1],
        textDecorationLine: "none",
        color: { default: "inherit", ":hover": { default: null, [media.hover]: color.foreground } },
        transitionProperty: "color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // end a long page in "…", as the page itself shows its whole title
    page: {
        display: "block",
        color: color.foreground,
        minWidth: 0,
        maxWidth: PAGE_WIDTH,
        overflow: "hidden",
        textOverflow: "ellipsis",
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

/** Render the ordered list of the trail on one line, folding the steps that do not fit. */
export function BreadcrumbList(
    properties: BreadcrumbElementProperties<JSX.OlHTMLAttributes<HTMLOListElement>>,
): JSX.Element {
    return (
        <Overflow xstyle={styles.overflow}>
            {renderElement("ol", "breadcrumb-list", properties, [text.sm, styles.list])}
        </Overflow>
    );
}

/** Render one step of the trail. */
export function BreadcrumbItem(
    properties: BreadcrumbElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>> & {
        /** The order steps hide in, lowest first and Infinity never. */
        readonly priority?: number;
    },
): JSX.Element {
    // hide in an overflow where it does not fit
    let element: HTMLElement | undefined;
    const entry = useOverflowEntry({
        kind: "item",
        element: () => element,
        priority: () => properties.priority,
    });
    const around = useContext(OverflowEntryContext);

    return (
        <OverflowEntryContext value={entry ?? around}>
            {renderElement("li", "breadcrumb-item", omit(properties, "priority"), styles.item, {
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
        state.hoverFill,
        styles.crumb,
        styles.link,
    ]);
}

/** Render the current page at the end of the trail. */
export function BreadcrumbPage(
    properties: BreadcrumbElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "breadcrumb-page", properties, styles.page, {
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
    const parent = useFoldedParent();

    // show only between two that show
    let element: HTMLElement | undefined;
    useOverflowEntry({ kind: "separator", element: () => element });

    // leave the chevron out beside a back arrow
    const drawn = () => [styles.item, styles.separator, parent() !== undefined && styles.unseen];

    return renderElement("li", "breadcrumb-separator", rest, drawn, {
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

/** Render a back arrow. */
export function BreadcrumbBack(
    properties: Omit<ButtonProperties, "children" | "variant" | "size" | "isIconOnly">,
): JSX.Element {
    const locale = useLocale();

    return (
        <Button
            {...properties}
            variant="ghost"
            size="sm"
            isIconOnly
            data-slot="breadcrumb-back"
            xstyle={[styles.ellipsis, properties.xstyle]}
        >
            <Icon icon={locale().direction === "rtl" ? "chevron-right" : "chevron-left"} />
        </Button>
    );
}

/** Render the menu of the steps that do not fit, or a back arrow where one step leads the page. */
export function BreadcrumbEllipsis(): JSX.Element {
    const parent = useFoldedParent();

    return (
        <Show
            when={parent()}
            fallback={
                <OverflowMenu>
                    <OverflowMenuTrigger isIconOnly size="sm" xstyle={styles.ellipsis} />
                    <OverflowMenuContent />
                </OverflowMenu>
            }
        >
            {(step) => (
                <BreadcrumbBack aria-label={step().label()} onClick={() => step().press()} />
            )}
        </Show>
    );
}

/** Follow the one step above the page while it does not fit, none where more or fewer fold. */
function useFoldedParent(): Accessor<OverflowEntry | undefined> {
    const overflow = useContext(OverflowContext);

    return () => {
        const [first, ...others] = overflow?.hidden() ?? [];
        const isFirst = first?.element()?.previousElementSibling === null;

        return isFirst && others.length === 0 ? first : undefined;
    };
}
