import { type Accessor, type JSX, omit, untrack } from "@destack/view";
import { tabbablesIn } from "../focus/index.ts";
import { LoadMore } from "../load-more/index.ts";
import { mergeProperties } from "../render/index.ts";
import { Spinner } from "../spinner/index.ts";
import {
    VirtualList,
    VirtualListItems,
    VirtualListLoader,
    type VirtualListItemsProperties,
    type VirtualListProperties,
} from "../virtual-list/index.ts";

/** The properties of a feed, the native element's attributes included. */
export interface FeedProperties<Item>
    extends
        Omit<VirtualListProperties, "orientation" | "lanes" | "children">,
        Pick<VirtualListItemsProperties<Item>, "each" | "estimateSize" | "itemKey"> {
    /** Read the label of an item, which labels its article. */
    readonly label: (item: Item) => string;
    /** Load more items: older ones in a feed that stays at its end, later ones otherwise. */
    readonly onLoadMore?: () => void;
    /** Whether items are loading. */
    readonly isLoading?: boolean;
    /** The number of items there are in all, where known. */
    readonly total?: number;
    /** Render an item. */
    readonly children: (item: Item, index: Accessor<number>) => JSX.Element;
}

/** Render an endless list of articles that loads more as it scrolls, as the ARIA feed pattern. */
export function Feed<Item>(properties: FeedProperties<Item>): JSX.Element {
    // load at the start of a feed that stays at its end, such as a conversation
    const rest = omit(
        properties,
        "each",
        "estimateSize",
        "itemKey",
        "label",
        "onLoadMore",
        "isLoading",
        "total",
        "children",
    );
    const isLoading = () => properties.isLoading === true;
    const isReversed = untrack(() => properties.anchorTo === "end");
    const hasLoader = untrack(() => properties.onLoadMore) !== undefined;
    const itemKey = untrack(() => properties.itemKey);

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

    // load more at the edge the feed loads at
    const loader = () =>
        hasLoader ? (
            <VirtualListLoader>
                <LoadMore onLoadMore={() => properties.onLoadMore?.()} isLoading={isLoading()}>
                    <Spinner />
                </LoadMore>
            </VirtualListLoader>
        ) : undefined;

    return (
        <VirtualList
            role="feed"
            tabindex="-1"
            aria-busy={isLoading() ? "true" : "false"}
            {...mergeProperties(keys, rest)}
            data-slot="feed"
        >
            {/* Loader before the items of a feed that stays at its end */}
            {isReversed ? loader() : undefined}

            {/* Articles */}
            <VirtualListItems
                each={properties.each}
                estimateSize={properties.estimateSize}
                {...(itemKey === undefined ? {} : { itemKey })}
                itemProperties={(item, index) => ({
                    role: "article",
                    tabindex: 0,
                    "aria-label": properties.label(item),
                    "aria-posinset": index + 1,
                    // tell assistive technology the total is unknown with -1, as ARIA defines
                    "aria-setsize": properties.total ?? -1,
                })}
            >
                {properties.children}
            </VirtualListItems>

            {/* Loader after the items otherwise */}
            {isReversed ? undefined : loader()}
        </VirtualList>
    );
}
