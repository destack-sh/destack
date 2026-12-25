import { type InfiniteQueryAccessor, type JSX, omit } from "@destack/view";
import { tabbablesIn } from "../focus/index.ts";
import { mergeProperties } from "../render/index.ts";
import {
    VirtualList,
    VirtualListItems,
    type VirtualListItemsProperties,
    type VirtualListProperties,
} from "../virtual-list/index.ts";

/** The properties of a feed, the native element's attributes included. */
export interface FeedProperties extends Omit<
    VirtualListProperties,
    "orientation" | "lanes" | "aria-busy"
> {
    /** The query of the feed's items, which marks the feed busy while it reads. */
    readonly query?: Pick<InfiniteQueryAccessor<unknown>, "isFetching">;
}

/** Render an endless list of articles, as the ARIA feed pattern. */
export function Feed(properties: FeedProperties): JSX.Element {
    // move between articles with the page keys, and past the feed with control and Home or End
    const keys = {
        onKeyDown: (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
            // leave the feed for the element before or after it
            const feed = event.currentTarget;
            if (event.ctrlKey && (event.key === "Home" || event.key === "End")) {
                const outside = tabbablesIn(feed.ownerDocument).filter(
                    (each) => !feed.contains(each),
                );
                const isAfter = (each: HTMLElement) =>
                    (feed.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
                const target =
                    event.key === "End"
                        ? outside.find(isAfter)
                        : outside.findLast((each) => !isAfter(each));
                event.preventDefault();
                target?.focus();

                return;
            }

            // find the article the focus is in
            const step = event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
            const article =
                event.target instanceof Element ? event.target.closest("[role=article]") : null;
            if (article === null) {
                return;
            }
            const index = Number(article.getAttribute("data-index"));
            const next = feed.querySelector(`[role=article][data-index="${String(index + step)}"]`);

            // focus the next or the previous one
            if (step !== 0 && next instanceof HTMLElement) {
                event.preventDefault();
                next.focus();
            }
        },
    };

    // leave the query off the element
    const rest = omit(properties, "query");

    return (
        <VirtualList
            role="feed"
            tabindex="-1"
            {...mergeProperties(keys, rest)}
            aria-busy={properties.query?.isFetching() === true ? "true" : "false"}
            data-slot="feed"
        />
    );
}

/** The properties of a feed's items. */
export interface FeedItemsProperties<Item> extends Omit<
    VirtualListItemsProperties<Item>,
    "itemProperties"
> {
    /** Read the label of an item, which labels its article. */
    readonly label: (item: Item) => string;
    /** The number of items there are in all, where known. */
    readonly total?: number;
}

/** Render a feed's items as articles. */
export function FeedItems<Item>(properties: FeedItemsProperties<Item>): JSX.Element {
    // place each item as an article among all of them
    const rest = omit(properties, "label", "total");

    return (
        <VirtualListItems
            {...rest}
            itemProperties={(item, index) => ({
                role: "article",
                tabindex: 0,
                "aria-label": properties.label(item),
                "aria-posinset": index + 1,
                // tell assistive technology the total is unknown with -1, as ARIA defines
                "aria-setsize": properties.total ?? -1,
            })}
        />
    );
}
