import { isSameList, nth, present } from "@destack/schema";
import { stroke } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    Show,
    useContext,
    untrack,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { CollectionBuilder } from "../collection/index.ts";
import { followOffset, type Scroll, ScrollerContext } from "../scroll-area/scroller.ts";
import { mergeProperties, renderElement, type Render } from "../render/index.ts";
import type { Axis } from "../position/index.ts";
import {
    Length,
    type ScrollBehavior,
    type VirtualItem,
    Virtualizer,
    type VirtualRect,
} from "../virtualizer/index.ts";

/** The reach of an item's focus ring outside its box: the ring and its offset. */
const REACH = `calc(${stroke.ring} + ${stroke.border})`;

/** The layout of a list before its items part gives it items: none, keyed and sized by nothing. */
const EMPTY = {
    count: 0,
    key: (index: number): string | number => index,
    estimateSize: (_index: number) => 0,
};

/** The styles of a virtual list and its items. */
const styles = style.create({
    list: {
        position: "relative",
        overscrollBehavior: "contain",
    },
    vertical: { overflowX: "hidden", overflowY: "auto" },
    horizontal: { overflowX: "auto", overflowY: "hidden" },
    items: {
        position: "relative",
        flexShrink: 0,
        // leave the reader's place to the virtualizer
        overflowAnchor: "none",
    },
    roomAcross: {
        marginInline: REACH,
    },
    roomDown: {
        marginBlock: REACH,
    },
    roomAround: {
        position: "relative",
        padding: REACH,
    },
    item: {
        position: "absolute",
    },
});

/** The sizes and places of a virtual list's items. */
const places = style.create({
    vertical: (size: number) => ({
        blockSize: `${String(size)}px`,
        inlineSize: `calc(100% - 2 * ${REACH})`,
    }),
    horizontal: (size: number) => ({
        inlineSize: `${String(size)}px`,
        blockSize: `calc(100% - 2 * ${REACH})`,
    }),
    down: (start: number, lane: number, lanes: number) => ({
        insetBlockStart: `${String(start)}px`,
        insetInlineStart: `${String((lane / lanes) * 100)}%`,
        inlineSize: `${String(100 / lanes)}%`,
    }),
    shiftDown: (shift: number) => ({ insetBlockStart: `${String(-shift)}px` }),
    shiftAcross: (shift: number) => ({ insetInlineStart: `${String(-shift)}px` }),
    gapDown: (gap: string) => ({ paddingBlockEnd: gap }),
    gapAcross: (gap: string) => ({ paddingInlineEnd: gap }),
    across: (start: number, lane: number, lanes: number) => ({
        insetInlineStart: `${String(start)}px`,
        insetBlockStart: `${String((lane / lanes) * 100)}%`,
        blockSize: `${String(100 / lanes)}%`,
    }),
});

/** The items a virtual list shows, which the list around it reads, such as a sortable container. */
export interface VirtualWindow {
    /** Every item's key in order, those out of view included. */
    readonly keys: Accessor<readonly string[]>;
    /** Each item's place in that order, by its key. */
    readonly positions: Accessor<ReadonlyMap<string, number>>;
    /** Scroll an item into view by its key, which mounts it. */
    readonly reveal: (key: string) => void;
    /** The element that scrolls the items. */
    readonly scroller: Accessor<HTMLElement | undefined>;
}

/** A list around a virtual list, which takes its window and asks for items mounted out of view. */
export interface VirtualHost {
    /** Take the window of the virtual list inside until the virtual list unmounts. */
    readonly add: (window: VirtualWindow) => void;
    /** The keys of items the virtual list mounts out of view, such as a dragged or focused one. */
    readonly persisted: Accessor<readonly string[]>;
}

/** The list around the nearest virtual list, null where none reads its window. */
export const VirtualHostContext = createContext<VirtualHost | null>(null);

/** The items of a virtual list as the list measures them, whatever their type. */
interface VirtualListCollection {
    /** Read the number of items. */
    readonly count: Accessor<number>;
    /** Read the key of each item by its index, as the items stand now. */
    readonly key: Accessor<(index: number) => string | number>;
    /** Estimate the size of an item along the scroll before it is measured, in pixels. */
    readonly estimateSize: (index: number) => number;
    /** Whether the items have keys of their own, beyond their indexes. */
    readonly isKeyed: boolean;
}

/** A virtual list as its parts read it. */
interface VirtualListParts {
    /** The virtualizer that says which items are in view. */
    readonly virtualizer: Virtualizer;
    /** The room after each item but the last, in pixels or as a CSS length. */
    readonly gap: Accessor<number | string>;
    /** The pixels from the scrolling element's start to the first item. */
    readonly scrollMargin: Accessor<number>;
    /** Take the items, which the list measures, until the items part unmounts. */
    readonly addItems: (items: VirtualListCollection) => void;
    /** Whether the view stays at the list's end, with the loader before the items. */
    readonly isAnchoredToEnd: boolean;
    /** Take the loader's element, which the list measures, until the loader unmounts. */
    readonly addLoader: (element: Accessor<HTMLElement | undefined>) => void;
}

/** The nearest virtual list, null outside one. */
const VirtualListContext = createContext<VirtualListParts | null>(null);

/** Read the nearest virtual list, refusing parts outside one. */
function useVirtualList(): VirtualListParts {
    const list = useContext(VirtualListContext);
    if (list === null) {
        throw new TypeError("virtual list part is invalid: renders outside a virtual list");
    }

    return list;
}

/** Read the virtualizer of the nearest virtual list, refusing elements outside one. */
export function useVirtualizer(): Virtualizer {
    return useVirtualList().virtualizer;
}

/** The properties of a virtual list's items, the native element's attributes included. */
export interface VirtualListItemsProperties<Item> extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "children"
> {
    /** Every item, in order. */
    readonly each: readonly Item[];
    /** Estimate the size of an item along the scroll before it is measured, in pixels. */
    readonly estimateSize: (index: number) => number;
    /** Read the key of an item, its index by default. */
    readonly itemKey?: (item: Item, index: number) => string | number;
    /** Read the attributes of an item's element, such as its role. */
    readonly itemProperties?:
        | ((item: Item, index: number) => JSX.HTMLAttributes<HTMLDivElement>)
        | undefined;
    /** Render an item. */
    readonly children: (item: Item, index: Accessor<number>) => JSX.Element;
    /** The StyleX styles applied after the items' styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** Render the items in view of the virtual list around, each at its place. */
export function VirtualListItems<Item>(properties: VirtualListItemsProperties<Item>): JSX.Element {
    // size the room by every item along the virtualizer's axis, the virtualizer fixed at mount
    const list = useVirtualList();
    const { virtualizer } = list;
    const isVertical = virtualizer.orientation === "vertical";
    const rest = omit(properties, "each", "estimateSize", "itemKey", "itemProperties", "children");

    // give the list the items to measure, keyed as they stand now
    const itemKey = untrack(() => properties.itemKey);
    list.addItems({
        count: () => properties.each.length,
        key: createMemo(() => {
            const { each } = properties;

            return (index: number) =>
                itemKey === undefined ? index : itemKey(nth(each, index), index);
        }),
        estimateSize: untrack(() => properties.estimateSize),
        isKeyed: itemKey !== undefined,
    });

    return renderElement(
        "div",
        "virtual-items",
        rest,
        () => [
            styles.items,
            isVertical ? styles.roomAcross : styles.roomDown,
            isVertical
                ? places.vertical(virtualizer.totalSize())
                : places.horizontal(virtualizer.totalSize()),
        ],
        {
            get children() {
                return (
                    <For each={virtualizer.items()} keyed={(virtual) => virtual.key}>
                        {(virtual) => (
                            <VirtualItemView
                                virtual={virtual}
                                virtualizer={virtualizer}
                                each={properties.each}
                                scrollMargin={list.scrollMargin()}
                                gap={list.gap()}
                                itemProperties={properties.itemProperties}
                            >
                                {properties.children}
                            </VirtualItemView>
                        )}
                    </For>
                );
            },
        },
    );
}

/** The properties of a virtual list's loader, the native element's attributes included. */
export interface VirtualListLoaderProperties extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class"
> {
    /** The StyleX styles applied after the loader's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/**
 * Render what loads more items, at the edge of the virtual list around that loads.
 *
 * It goes before the items in a list anchored to its end, and after them otherwise.
 * A list anchored to its end then keeps its place by an item, never by the loader.
 */
export function VirtualListLoader(properties: VirtualListLoaderProperties): JSX.Element {
    // give the list the loader's element, which it measures as the room before its items
    const list = useVirtualList();
    const [element, setElement] = createSignal<HTMLElement>();
    list.addLoader(element);

    // move a loader before the items along with them
    const shift = (): style.Styles => {
        const { virtualizer, isAnchoredToEnd } = list;
        if (!isAnchoredToEnd) {
            return null;
        }

        return virtualizer.orientation === "vertical"
            ? places.shiftDown(virtualizer.shift())
            : places.shiftAcross(virtualizer.shift());
    };

    return renderElement(
        "div",
        "virtual-list-loader",
        properties,
        () => [styles.roomAround, shift()],
        { ref: setElement },
    );
}

/** Render one item in view at its place, measured as it renders. */
function VirtualItemView<Item>(properties: {
    /** The item's place in view. */
    readonly virtual: Accessor<VirtualItem>;
    /** The virtualizer that measures it. */
    readonly virtualizer: Virtualizer;
    /** Every item of the list. */
    readonly each: readonly Item[];
    /** The pixels before the list in its scroller. */
    readonly scrollMargin: number;
    /** The room after the item unless it is the last. */
    readonly gap: number | string;
    /** The attributes of the item's element, such as its role. */
    readonly itemProperties: VirtualListItemsProperties<Item>["itemProperties"];
    /** Render the item's content. */
    readonly children: (item: Item, index: Accessor<number>) => JSX.Element;
}): JSX.Element {
    // render the item's content once per item, however often its place changes
    const index = () => properties.virtual().index;
    const item = createMemo(() => properties.each[index()]);
    const start = () => properties.virtual().start - properties.scrollMargin;
    const lane = () => properties.virtual().lane;
    const lanes = () => properties.virtualizer.lanes();

    // leave the gap after every item but the last, measured with the item
    const gap = (): style.Styles => {
        // leave no gap after the last item
        const length = lengthOf(properties.gap);
        if (index() === properties.each.length - 1) {
            return null;
        }

        return properties.virtualizer.orientation === "vertical"
            ? places.gapDown(length)
            : places.gapAcross(length);
    };

    return (
        <Show when={item()} keyed>
            {(shown) => {
                // measure the item's element once it is in the document
                const [element, setElement] = createSignal<HTMLDivElement | undefined>(undefined, {
                    ownedWrite: true,
                });
                properties.virtualizer.measure(element);

                return (
                    <div
                        data-slot="virtual-item"
                        ref={(mounted) => void setElement(mounted)}
                        {...properties.itemProperties?.(shown, index())}
                        {...properties.virtualizer.itemAttributes(properties.virtual())}
                        {...style.attrs(
                            styles.item,
                            properties.virtualizer.orientation === "vertical"
                                ? places.down(start(), lane(), lanes())
                                : places.across(start(), lane(), lanes()),
                            gap(),
                        )}
                    >
                        {properties.children(shown, index)}
                    </div>
                );
            }}
        </Show>
    );
}

/** The properties of a virtual list, the native element's attributes included. */
export interface VirtualListProperties extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "children"
> {
    /** The axis the items run along, vertical by default. */
    readonly orientation?: Axis;
    /** What scrolls the items: the list itself, by default, or the page around it. */
    readonly scroll?: Scroll;
    /** The number of lanes across the scroll, such as the columns of a grid, one by default. */
    readonly lanes?: number;
    /** The room between items, in pixels or as a CSS length such as a space token. */
    readonly gap?: number | string;
    /** The items rendered beyond the visible ones on either side, eight by default. */
    readonly overscan?: number;
    /** The end the view stays at as items come and go, the start by default. */
    readonly anchorTo?: "start" | "end";
    /** Whether the view follows items added at the end while it is at the end. */
    readonly followOnAppend?: boolean | ScrollBehavior;
    /** The distance from the end that still counts as at the end, in pixels. */
    readonly scrollEndThreshold?: number;
    /** The size the list is taken to have before it is measured. */
    readonly initialRect?: VirtualRect;
    /** The list's parts: its items, and a loader at the edge it loads at. */
    readonly children: JSX.Element;
    /** The StyleX styles applied after the list's styles, usually its size. */
    readonly xstyle?: style.Styles;
}

/** Render a long list that scrolls, with only the items in view in the document. */
export function VirtualList(properties: VirtualListProperties): JSX.Element {
    // follow the scrolling element: the list itself, or the page around it
    const locale = useLocale();
    const environment = useEnvironment();
    const [list, setList] = createSignal<HTMLElement>();
    const orientation = untrack(() => properties.orientation ?? "vertical");
    const isAnchoredToEnd = untrack(() => properties.anchorTo === "end");
    const scroll = untrack(() => properties.scroll ?? "self");
    const page = useContext(ScrollerContext);

    // refuse a page scroll outside a page, or one across or from the end
    if (scroll === "page" && page === null) {
        throw new TypeError("virtual list with page scroll needs a scroller around it");
    } else if (scroll === "page" && (orientation === "horizontal" || isAnchoredToEnd)) {
        throw new TypeError("virtual list with page scroll needs to run down from its start");
    }
    const scroller = scroll === "page" && page !== null ? page : list;

    // follow where the items start in the page that scrolls them, unknown until the list mounts
    const [offset, setOffset] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    if (scroll === "page") {
        createEffect(
            () => ({ list: list(), page: scroller() }),
            (next) =>
                next.list === undefined || next.page === undefined
                    ? undefined
                    : followOffset(next.list, next.page, setOffset),
        );
    }

    // take the loader's size as the room before the items in a list anchored to its end
    const loaders = new CollectionBuilder<Accessor<HTMLElement | undefined>>();
    const addLoader = (element: Accessor<HTMLElement | undefined>) => {
        // refuse a second loader
        if (untrack(() => loaders.size()) > 0) {
            throw new TypeError("virtual list is invalid: has several loaders");
        }

        // take the loader's element until the loader unmounts
        loaders.add(element);
    };
    const loaderSize = createElementSize(() => loaders.items()[0]?.());
    const scrollMargin = () => {
        // start the items where the list starts in the page around it
        if (scroll === "page") {
            return offset() ?? 0;
        }

        // take no room for a loader after the items, nor before it is measured
        const size = orientation === "vertical" ? loaderSize.height : loaderSize.width;

        return !isAnchoredToEnd || size === null ? 0 : size;
    };

    // take the items its items part adds as it mounts, one part per list
    const collections = new CollectionBuilder<VirtualListCollection>();
    const items = (): VirtualListCollection | undefined => collections.items()[0];
    const host = useContext(VirtualHostContext);
    const addItems = (given: VirtualListCollection) => {
        // refuse a second items part
        if (untrack(items) !== undefined) {
            throw new TypeError("virtual list is invalid: has several items parts");
        }
        // refuse unkeyed items a list around reads
        else if (host !== null && !given.isKeyed) {
            throw new TypeError("virtual list inside a list that reads it needs an item key");
        }

        // take the items until the items part unmounts
        collections.add(given);
    };

    // read every item's key for the list around
    const keys = createMemo(
        () => {
            // read none without a list around or items
            const collection = items();
            if (host === null || collection === undefined) {
                return [];
            }

            // key each item as the items stand now
            const key = collection.key();

            return Array.from({ length: collection.count() }, (_, index) => String(key(index)));
        },
        { equals: isSameList },
    );
    const positions = createMemo(() => new Map(keys().map((key, index) => [key, index] as const)));
    const persisted = createMemo((previous: readonly number[] | undefined) => {
        // find the index of each key a list around asks for
        const next = (host?.persisted() ?? []).flatMap((key) => {
            const index = positions().get(key);

            return index === undefined ? [] : [index];
        });

        return previous !== undefined && previous.join() === next.join() ? previous : next;
    });

    // say which items are in view
    const fixed = untrack(() => ({
        overscan: properties.overscan,
        anchorTo: properties.anchorTo,
        followOnAppend: properties.followOnAppend,
        scrollEndThreshold: properties.scrollEndThreshold,
        initialRect: properties.initialRect,
    }));
    const gapLength = new Length(() => lengthOf(properties.gap ?? 0));
    const gapPixels = () =>
        typeof properties.gap === "string" ? gapLength.pixels() : (properties.gap ?? 0);

    // leave the items room for their focus rings, none until it is measured on mount
    const reachLength = new Length(() => REACH);
    const reach = () => reachLength.pixels() ?? 0;
    const layout = createMemo(() => {
        // lay out no items before the items part gives them
        const collection = items();
        if (collection === undefined) {
            return EMPTY;
        }

        // estimate every item but the last with the gap after it, as its measure has it
        const pixels = gapPixels();
        const count = collection.count();
        const last = count - 1;
        const estimateSize = (index: number) => {
            const size = collection.estimateSize(index);

            return index < last ? size + present(pixels, "the virtual list's gap") : size;
        };

        return { count, key: collection.key(), estimateSize };
    });
    const virtualizer = new Virtualizer({
        count: () => layout().count,
        estimateSize: () => layout().estimateSize,
        paddingStart: reach,
        paddingEnd: reach,
        // lay items out once the gap is measured, and in a page once the items' start in it is known
        isEnabled: () => gapPixels() !== undefined && (scroll === "self" || offset() !== undefined),
        scrollElement: scroller,
        orientation,
        lanes: () => properties.lanes ?? 1,
        scrollMargin,
        direction: () => locale().direction,
        itemKey: () => layout().key,
        overscan: fixed.overscan,
        anchorTo: fixed.anchorTo,
        followOnAppend: fixed.followOnAppend,
        scrollEndThreshold: fixed.scrollEndThreshold,
        initialRect: fixed.initialRect,
        persisted,
    });

    // hand the window to the list around
    host?.add({
        keys,
        positions,
        scroller,
        reveal: (key) => {
            const index = positions().get(key);
            if (index === undefined) {
                throw new RangeError(`virtual list reveal of a missing key '${key}'`);
            }
            virtualizer.scrollToIndex(index);
        },
    });

    // start a list that stays at its end at its end
    createEffect(scroller, (element) => {
        // leave a list that starts at its start alone
        if (element === undefined || !isAnchoredToEnd) {
            return undefined;
        }

        // put the view at the end at once, before anything watches where it is
        if (orientation === "vertical") {
            element.scrollTop = element.scrollHeight;
        } else {
            const direction = untrack(locale).direction;
            element.scrollLeft = element.scrollWidth * (direction === "rtl" ? -1 : 1);
        }

        // then again once the items are measured
        const frame = new AbortController();
        void environment.display.frame(frame.signal).then(
            () => virtualizer.scrollToEnd(),
            (error: unknown) => {
                if (!frame.signal.aborted) {
                    throw error;
                }
            },
        );

        return () => frame.abort();
    });
    const rest = omit(
        properties,
        "orientation",
        "scroll",
        "lanes",
        "gap",
        "overscan",
        "anchorTo",
        "followOnAppend",
        "scrollEndThreshold",
        "initialRect",
        "children",
    );

    // give the parts the list
    const parts: VirtualListParts = {
        virtualizer,
        gap: () => properties.gap ?? 0,
        scrollMargin,
        addItems,
        isAnchoredToEnd,
        addLoader,
    };

    return (
        <VirtualListContext value={parts}>
            {renderElement(
                "div",
                "virtual-list",
                rest,
                () => [styles.list, scroll === "self" && styles[orientation]],
                mergeProperties(
                    {
                        "data-orientation": orientation,
                        get tabindex() {
                            return host === null ? "0" : undefined;
                        },
                        get children() {
                            return (
                                <>
                                    {/* Gap length */}
                                    <Show when={typeof properties.gap === "string"}>
                                        {gapLength.render()}
                                    </Show>
                                    {reachLength.render()}

                                    {/* Parts */}
                                    {properties.children}
                                </>
                            );
                        },
                    },
                    { ref: setList },
                ),
            )}
        </VirtualListContext>
    );
}

/** Write a gap as a CSS length, a number in pixels. */
function lengthOf(gap: number | string): string {
    return typeof gap === "number" ? `${String(gap)}px` : gap;
}
