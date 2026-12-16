import { field } from "@destack/object";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import { icons } from "../icon/icons.stylex.ts";
import { createControllableSignal, For, type JSX, omit, useLocale, untrack } from "@destack/view";
import { type ElementProperties, type Render, renderElement } from "../render/index.ts";
import { Button } from "../button/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of a pagination and its elements. */
const styles = style.create({
    pagination: {
        display: "flex",
        justifyContent: "center",
        width: "100%",
    },
    content: {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "center",
        alignItems: "center",
        gap: space[1],
    },
    step: {
        paddingInline: space.controlBase,
    },
    label: {
        // show only the arrow on a narrow page
        display: { default: "inline", [media.maxSm]: "none" },
    },
    current: {
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            [media.forcedColors]: "Highlight",
        },
        color: { default: color.foreground, [media.forcedColors]: "HighlightText" },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
    },
    // set the icon at a button's size, beside the page links
    ellipsis: {
        [icons.size]: icon.base,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size[2],
        height: size[2],
    },
});

/** The properties of an element of a pagination, the native element's attributes included. */
export type PaginationElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties people change in a page link's controls and inspector. */
const PAGINATION_LINK_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
    size: Button.properties.size,
};

/** The properties of a page link besides its declared ones: the native link's attributes. */
export type PaginationLinkAttributes = PaginationElementProperties<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** Render another element with the link's attributes, the native anchor by default. */
    readonly render?: Render;
};

/** Render the navigation landmark of a list of pages. */
export function Pagination(
    properties: PaginationElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    const locale = useLocale();

    return renderElement("nav", "pagination", properties, styles.pagination, {
        get "aria-label"() {
            return locale().render(t.context("title")`Pagination`);
        },
    });
}

/** Render the list of a pagination's links. */
export function PaginationContent(
    properties: PaginationElementProperties<JSX.HTMLAttributes<HTMLUListElement>>,
): JSX.Element {
    return renderElement("ul", "pagination-content", properties, styles.content);
}

/** Render one entry of a pagination's list. */
export function PaginationItem(
    properties: PaginationElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    return renderElement("li", "pagination-item", properties, null);
}

/** Render a link to a page, marked as the current page when active. */
export const PaginationLink = defineComponent({
    name: "paginationLink",
    properties: PAGINATION_LINK_PROPERTIES,
    render(
        properties: RenderProperties<PaginationLinkAttributes, typeof PAGINATION_LINK_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "active", "size");

        return renderElement(
            "a",
            "pagination-link",
            rest,
            () => [
                Button.styles({
                    variant: properties.active ? "outline" : "ghost",
                    size: properties.size,
                    isIconOnly: true,
                }),
                properties.active && styles.current,
            ],
            {
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
            },
        );
    },
});

/** The properties of a page link, the native link's attributes included. */
export type PaginationLinkProperties = ComponentProperties<typeof PaginationLink>;

/** Render the link to the previous page, its arrow pointing against the text. */
export function PaginationPrevious(
    properties: Omit<PaginationLinkProperties, "children">,
): JSX.Element {
    const locale = useLocale();
    const rest = omit(properties, "xstyle", "style");

    return (
        <PaginationLink
            aria-label={locale().render(t`Go to the previous page`)}
            data-slot="pagination-previous"
            size="default"
            {...rest}
            xstyle={[styles.step, properties.xstyle]}
        >
            <Icon icon={locale().direction === "rtl" ? "chevron-right" : "chevron-left"} />
            <span {...style.attrs(styles.label)}>
                {locale().render(t.context("action")`Previous`)}
            </span>
        </PaginationLink>
    );
}

/** Render the link to the next page, its arrow pointing along the text. */
export function PaginationNext(
    properties: Omit<PaginationLinkProperties, "children">,
): JSX.Element {
    const locale = useLocale();
    const rest = omit(properties, "xstyle", "style");

    return (
        <PaginationLink
            aria-label={locale().render(t`Go to the next page`)}
            data-slot="pagination-next"
            size="default"
            {...rest}
            xstyle={[styles.step, properties.xstyle]}
        >
            <span {...style.attrs(styles.label)}>{locale().render(t.context("action")`Next`)}</span>
            <Icon icon={locale().direction === "rtl" ? "chevron-left" : "chevron-right"} />
        </PaginationLink>
    );
}

/** Render the mark for pages left out of a long list. */
export function PaginationEllipsis(
    properties: PaginationElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    const locale = useLocale();

    return renderElement("span", "pagination-ellipsis", properties, styles.ellipsis, {
        get children() {
            return (
                <>
                    <Icon icon="ellipsis" />
                    <span {...style.attrs(visuallyHiddenStyle())}>
                        {locale().render(t.context("title")`More pages`)}
                    </span>
                </>
            );
        },
    });
}

/** The page range's entries: a page number, or a gap of left-out pages. */
export type PaginationEntry = number | "ellipsis";

/** The properties of a page range: the pages, the current one and the links to each. */
export interface PaginationRangeProperties {
    /** The number of pages. */
    readonly count: number;
    /** The current page, from one, which makes the state controlled. */
    readonly page?: number;
    /** The page current at first while uncontrolled, one by default. */
    readonly defaultPage?: number;
    /** Handle the person choosing a page, which stops the links navigating. */
    readonly onPageChange?: (page: number) => void;
    /** The address of a page. */
    readonly href: (page: number) => string;
    /** The pages shown on either side of the current one, one by default. */
    readonly siblingCount?: number;
    /** The pages shown at either end, one by default. */
    readonly boundaryCount?: number;
}

/** List the pages from one page to another, none when the range is empty. */
function pageRange(from: number, to: number): number[] {
    return Array.from({ length: Math.max(to - from + 1, 0) }, (_, index) => from + index);
}

/** List the entries of a page range. */
export function paginationEntries(
    page: number,
    count: number,
    siblings = 1,
    boundaries = 1,
): readonly PaginationEntry[] {
    // the pages at either end
    const start = pageRange(1, Math.min(boundaries, count));
    const end = pageRange(Math.max(count - boundaries + 1, boundaries + 1), count);

    // clamp the current page and its siblings away from the ends
    const first = Math.max(
        Math.min(page - siblings, count - boundaries - siblings * 2 - 1),
        boundaries + 2,
    );
    const last = Math.min(
        Math.max(page + siblings, boundaries + siblings * 2 + 2),
        (end[0] ?? count + 1) - 2,
    );

    // mark left-out pages with a gap or show the one page it would hide
    const before: PaginationEntry[] =
        first > boundaries + 2
            ? ["ellipsis"]
            : boundaries + 1 < count - boundaries
              ? [boundaries + 1]
              : [];
    const after: PaginationEntry[] =
        last < count - boundaries - 1
            ? ["ellipsis"]
            : count - boundaries > boundaries
              ? [count - boundaries]
              : [];

    return [...start, ...before, ...pageRange(first, last), ...after, ...end];
}

/** Render the steps and the links to each page around the current one. */
export function PaginationRange(properties: PaginationRangeProperties): JSX.Element {
    // follow the controlled page or the list's own
    const [page, setPage] = createControllableSignal({
        isControlled: () => properties.page !== undefined,
        value: () => properties.page ?? 1,
        defaultValue: untrack(() => properties.defaultPage) ?? 1,
        onChange: (next) => properties.onPageChange?.(next),
    });
    const go = (target: number) => (event: MouseEvent) => {
        // page in place when the owner handles the change
        if (properties.onPageChange !== undefined) {
            event.preventDefault();
        }
        setPage(target);
    };

    return (
        <PaginationContent>
            <PaginationItem>
                <PaginationPrevious
                    href={properties.href(Math.max(page() - 1, 1))}
                    aria-disabled={page() <= 1 ? "true" : undefined}
                    onClick={go(Math.max(page() - 1, 1))}
                />
            </PaginationItem>
            <For
                each={paginationEntries(
                    page(),
                    properties.count,
                    properties.siblingCount,
                    properties.boundaryCount,
                )}
            >
                {(entry) => (
                    <PaginationItem>
                        {entry === "ellipsis" ? (
                            <PaginationEllipsis />
                        ) : (
                            <PaginationLink
                                href={properties.href(entry)}
                                active={entry === page()}
                                onClick={go(entry)}
                            >
                                {entry}
                            </PaginationLink>
                        )}
                    </PaginationItem>
                )}
            </For>
            <PaginationItem>
                <PaginationNext
                    href={properties.href(Math.min(page() + 1, properties.count))}
                    aria-disabled={page() >= properties.count ? "true" : undefined}
                    onClick={go(Math.min(page() + 1, properties.count))}
                />
            </PaginationItem>
        </PaginationContent>
    );
}
