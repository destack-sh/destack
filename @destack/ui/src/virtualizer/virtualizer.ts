import { nth } from "@destack/schema";
import * as virtual from "@tanstack/virtual-core";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    untrack,
} from "@destack/view";
import type { Direction } from "@destack/locale";
import type { Axis } from "../position/index.ts";

/** The items a virtualizer renders beyond the visible ones on either side. */
const OVERSCAN = 8;

/** The reactive settings an engine starts with: no items, disabled until its settings arrive. */
const INERT: ReturnType<typeof reactiveOf> = {
    count: 0,
    estimateSize: () => 0,
    lanes: 1,
    getItemKey: virtual.defaultKeyExtractor,
    rangeExtractor: virtual.defaultRangeExtractor,
    paddingStart: 0,
    paddingEnd: 0,
    scrollMargin: 0,
    enabled: false,
    isRtl: false,
};

/** An item a virtualizer renders: its index, key, lane, and where it starts and ends in pixels. */
export type VirtualItem = virtual.VirtualItem;

/** The visible range a virtualizer extracts the rendered indexes from. */
export type VirtualRange = virtual.Range;

/** A width and a height in pixels. */
export type VirtualRect = virtual.Rect;

/** Where a scroll puts an item: at the start, the center, the end, or the nearest edge. */
export type ScrollAlignment = "start" | "center" | "end" | "auto";

/** How a scroll moves: at once or smoothly. */
export type ScrollBehavior = "auto" | "smooth" | "instant";

/** Where and how a scroll lands. */
export interface ScrollOptions {
    /** Where the scroll puts the item, the nearest edge by default. */
    readonly align?: ScrollAlignment;
    /** How the scroll moves, at once by default. */
    readonly behavior?: ScrollBehavior;
}

/** What a virtualizer measures and how it scrolls. */
export interface VirtualizerOptions {
    /** The number of items. */
    readonly count: Accessor<number>;
    /** Read how to estimate an item's size before it is measured, a new one measuring all again. */
    readonly estimateSize: Accessor<(index: number) => number>;
    /** Read the element that scrolls the items, the window when absent. */
    readonly scrollElement?: Accessor<HTMLElement | undefined>;
    /** The axis the items run along, vertical by default. */
    readonly orientation?: Axis;
    /** The number of lanes across the scroll, such as the columns of a grid, one by default. */
    readonly lanes?: Accessor<number>;
    /** Whether an item joins the shortest lane by its estimate or by its measured size. */
    readonly laneAssignment?: "estimate" | "measured";
    /** The room between items, in pixels. */
    readonly gap?: number | undefined;
    /** The items rendered beyond the visible ones on either side, eight by default. */
    readonly overscan?: number | undefined;
    /** Read how to key an item of the items as they stand, by its index by default. */
    readonly itemKey?: Accessor<(index: number) => string | number> | undefined;
    /** Choose the indexes to render for a visible range, such as sticky headers beside it. */
    readonly rangeExtractor?: (range: VirtualRange) => number[];
    /** The indexes rendered out of view too, such as a dragged or focused item's. */
    readonly persisted?: Accessor<readonly number[]>;
    /** The room before the first item, in pixels. */
    readonly paddingStart?: Accessor<number>;
    /** The room after the last item, in pixels. */
    readonly paddingEnd?: Accessor<number>;
    /** The room a scroll to an item leaves after it, in pixels. */
    readonly scrollPaddingEnd?: number;
    /** The distance from the scrolling element's start to the first item, in pixels. */
    readonly scrollMargin?: Accessor<number>;
    /** The end the view stays at as items come and go, the start by default. */
    readonly anchorTo?: "start" | "end" | undefined;
    /** Whether the view follows items added at the end while it is at the end. */
    readonly followOnAppend?: boolean | ScrollBehavior | undefined;
    /** The distance from the end that still counts as at the end, in pixels. */
    readonly scrollEndThreshold?: number | undefined;
    /** The size the scrolling element is taken to have before it is measured. */
    readonly initialRect?: VirtualRect | undefined;
    /** The scroll position at first, in pixels. */
    readonly initialOffset?: number | undefined;
    /** The measurements of an earlier virtualizer, from its snapshot. */
    readonly initialMeasurements?: readonly VirtualItem[];
    /** Report whether the virtualizer measures and renders, true by default. */
    readonly isEnabled?: Accessor<boolean>;
    /** The direction a horizontal list's text runs in, left to right by default. */
    readonly direction?: Accessor<Direction>;
}

/** The items of a long list in view as it scrolls, after TanStack Virtual. */
export class Virtualizer {
    /** The axis the items run along. */
    readonly orientation: Axis;
    /** The number of lanes across the scroll. */
    readonly lanes: Accessor<number>;
    /** The engine. */
    readonly #core:
        | virtual.Virtualizer<HTMLElement, Element>
        | virtual.Virtualizer<Window, Element>;
    /** Count each change the engine reports. */
    readonly #revision: Accessor<number>;
    /** The engine's settings, given to it as they change. */
    readonly #settings: Accessor<ReturnType<typeof settingsOf>>;
    /** Replace some of the engine's settings. */
    readonly #update: (settings: VirtualizerSettings) => void;
    /** Whether the engine scrolls smoothly to a place. */
    #isSmooth = false;

    /** Follow which items are in view as their element or the window scrolls. */
    constructor(options: VirtualizerOptions) {
        // count each change the engine reports
        const [revision, setRevision] = createSignal(0, { ownedWrite: true });
        this.#revision = revision;
        this.orientation = options.orientation ?? "vertical";
        this.lanes = options.lanes ?? (() => 1);
        // start the engine empty and disabled, leaving the accessors, which may still load, to the settings memo
        const shared = {
            ...fixedOf(options),
            ...INERT,
            measureElement: measureShown,
            onChange: () => {
                // end a smooth scroll with the scrolling
                this.#isSmooth &&= this.#core.isScrolling;
                setRevision((count) => count + 1);
            },
        };

        // scroll an element where one is given, the window otherwise
        const scrollElement = options.scrollElement;
        if (scrollElement === undefined) {
            const core = new virtual.Virtualizer<Window, Element>({
                ...shared,
                getScrollElement: () => (typeof window === "undefined" ? null : window),
                observeElementRect: virtual.observeWindowRect,
                observeElementOffset: virtual.observeWindowOffset,
                scrollToFn: (offset, scroll, engine) => {
                    this.#isSmooth = scroll.behavior === "smooth";
                    virtual.windowScroll(offset, scroll, engine);
                },
            });
            this.#core = core;
            this.#update = (settings) => Virtualizer.#replace(core, settings);
        } else {
            const core = new virtual.Virtualizer<HTMLElement, Element>({
                ...shared,
                getScrollElement: () => untrack(scrollElement) ?? null,
                observeElementRect: virtual.observeElementRect,
                observeElementOffset: virtual.observeElementOffset,
                scrollToFn: (offset, scroll, engine) => {
                    this.#isSmooth = scroll.behavior === "smooth";
                    virtual.elementScroll(offset, scroll, engine);
                },
            });
            this.#core = core;
            this.#update = (settings) => Virtualizer.#replace(core, settings);
        }

        // give the engine its settings as they change, measuring again under a new estimate
        this.#settings = createMemo((previous: ReturnType<typeof settingsOf> | undefined) => {
            const settings = settingsOf(options);
            untrack(() => {
                this.#update(settings);
                if (previous !== undefined && previous.estimateSize !== settings.estimateSize) {
                    this.#core.measure();
                }
            });

            return settings;
        }, undefined);

        // attach to the scrolling element and place the scroll once the items have rendered
        createEffect(
            () => {
                this.#settings();
                scrollElement?.();
            },
            () => untrack(() => this.#core._willUpdate()),
        );

        // lay the items out under a new estimate, then measure the rendered ones again
        const estimate = createMemo(() => this.#settings().estimateSize);
        createEffect(
            estimate,
            () =>
                untrack(() => {
                    this.#core.getVirtualItems();
                    for (const element of this.#core.elementsCache.values()) {
                        if (element.isConnected) {
                            this.#core.measureElement(element);
                        }
                    }
                }),
            { defer: true },
        );
        onCleanup(this.#core._didMount());
    }

    /** Replace some of an engine's settings, staying at the row in view once it scrolled. */
    static #replace<Scroller extends HTMLElement | Window>(
        core: virtual.Virtualizer<Scroller, Element>,
        settings: VirtualizerSettings,
    ): void {
        // ask setOptions to stay at the row in view once past the first item
        const options = { ...core.options, ...settings };
        const { anchorTo } = options;
        const isPast = (core.scrollOffset ?? 0) > options.scrollMargin;
        const isStaying = isPast && !Virtualizer.#isMoved(core, options);
        core.setOptions({ ...options, anchorTo: isStaying ? "end" : anchorTo });

        // restore anchorTo, which setOptions reads only during the call and resizes read after
        core.options.anchorTo = anchorTo;
    }

    /** Report whether the row in view moves further than the row after it. */
    static #isMoved<Scroller extends HTMLElement | Window>(
        core: virtual.Virtualizer<Scroller, Element>,
        next: Pick<virtual.VirtualizerOptions<Scroller, Element>, "count" | "getItemKey">,
    ): boolean {
        // find the row in view and the one after it
        const row = core.getVirtualItemForOffset(core.scrollOffset ?? 0);
        const after = row === undefined ? undefined : core.measurementsCache[row.index + 1];
        if (row === undefined || after === undefined) {
            return false;
        }

        // find where both go
        let rowIndex: number | undefined;
        let afterIndex: number | undefined;
        for (let index = 0; index < next.count; index++) {
            const key = next.getItemKey?.(index) ?? index;
            if (key === row.key) {
                rowIndex = index;
            } else if (key === after.key) {
                afterIndex = index;
            }

            // compare how far each goes
            if (rowIndex !== undefined && afterIndex !== undefined) {
                return Math.abs(rowIndex - row.index) > Math.abs(afterIndex - after.index);
            }
        }

        return false;
    }

    /** Follow the engine's settings and each change it reports. */
    #read(): void {
        this.#settings();
        this.#revision();
    }

    /** Read the items in or near view. */
    items(): readonly VirtualItem[] {
        this.#read();

        return this.#core.getVirtualItems();
    }

    /** Read how far a touch shifts the items before their places until it ends, in pixels. */
    shift(): number {
        const [item] = this.items();

        return item === undefined
            ? 0
            : nth(this.#core.measurementsCache, item.index).start - item.start;
    }

    /** Replace the room a scroll to an item leaves before it, in pixels. */
    setScrollPaddingStart(room: number): void {
        this.#update({ scrollPaddingStart: room });
    }

    /** Read an item's measured size in pixels, none before its element is measured. */
    sizeOf(index: number): number | undefined {
        this.#revision();

        return this.#core.itemSizeCache.get(this.#core.options.getItemKey(index));
    }

    /** Read the size of every item together, in pixels. */
    totalSize(): number {
        this.#read();

        return this.#core.getTotalSize();
    }

    /** Read the room the run of items in view leaves before and after it, persisted ones aside. */
    spacers(): { readonly before: number; readonly after: number } {
        // read the run of items around the range, leaving every item's room after a view without one
        const range = this.range();
        const items = range === undefined ? this.items() : runOf(this.items(), range.startIndex);
        const first = items[0];
        const last = items.at(-1);
        if (first === undefined || last === undefined) {
            return { before: 0, after: this.totalSize() };
        }

        // measure from the run's first item, less the room the persisted items around it take in flow
        const margin = this.#settings().scrollMargin;
        const rendered = this.items();
        const outside = {
            before: sizeOf(rendered.filter((item) => item.index < first.index)),
            after: sizeOf(rendered.filter((item) => item.index > last.index)),
        };

        return {
            before: first.start - margin - outside.before,
            after: this.totalSize() - (last.end - margin) - outside.after,
        };
    }

    /** Read the first index of the run of items in view, after the persisted ones before it. */
    runStart(): number {
        const range = this.range();
        const items = range === undefined ? this.items() : runOf(this.items(), range.startIndex);

        return items[0]?.index ?? 0;
    }

    /** Read the first and last index in view, none before the first measurement. */
    range(): { readonly startIndex: number; readonly endIndex: number } | undefined {
        this.#read();

        return this.#core.range ?? undefined;
    }

    /** Report whether the list scrolls right now. */
    isScrolling(): boolean {
        this.#read();

        return this.#core.isScrolling;
    }

    /** Read the scroll position, in pixels, none before the first measurement. */
    scrollOffset(): number | undefined {
        this.#read();

        return this.#core.scrollOffset ?? undefined;
    }

    /** Read the way the list last scrolled, none before it scrolled. */
    scrollDirection(): "forward" | "backward" | undefined {
        this.#read();

        return this.#core.scrollDirection ?? undefined;
    }

    /** Read the distance from the view's end to the list's end, in pixels. */
    distanceFromEnd(): number {
        this.#read();

        return this.#core.getDistanceFromEnd();
    }

    /** Report whether the view is at the list's end, within a threshold in pixels. */
    isAtEnd(threshold?: number): boolean {
        this.#read();

        return this.#core.isAtEnd(threshold);
    }

    /** Read the item at a scroll position. */
    itemAt(offset: number): VirtualItem | undefined {
        return this.#core.getVirtualItemForOffset(offset);
    }

    /** Read the scroll position that shows an item, none for an index out of range. */
    offsetOf(index: number, align: ScrollAlignment = "auto"): number | undefined {
        return this.#core.getOffsetForIndex(index, align)?.[0];
    }

    /** Read the attributes a rendered item's element spreads: its index, which measuring reads. */
    itemAttributes(item: VirtualItem) {
        return { "data-index": item.index };
    }

    /** Measure an item's element whenever it mounts, and stop as it unmounts. */
    measure(element: Accessor<Element | undefined>): void {
        createEffect(element, (mounted) => {
            // wait for an item that renders later, such as one whose content loads
            if (mounted === undefined) {
                return undefined;
            }

            // measure the element in place, which has its index in `data-index`
            this.#core.measureElement(mounted);

            // measure it at once while the person scrolls, which the engine puts off
            if (this.#core.isScrolling && !this.#isSmooth) {
                const index = this.#core.indexFromElement(mounted);
                this.#core.resizeItem(index, measureShown(mounted, undefined, this.#core));
            }

            // stop measuring it once the flush that unmounts it takes it out of the document
            return () => queueMicrotask(() => this.#core.measureElement(null));
        });
    }

    /** Set the size of an item, in pixels. */
    resize(index: number, size: number): void {
        this.#core.resizeItem(index, size);
    }

    /** Scroll an item into view. */
    scrollToIndex(index: number, options: ScrollOptions = {}): void {
        this.#core.scrollToIndex(index, { align: "auto", ...options });
    }

    /** Scroll to a position, in pixels. */
    scrollToOffset(offset: number, options: ScrollOptions = {}): void {
        this.#core.scrollToOffset(offset, options);
    }

    /** Scroll by a distance, in pixels. */
    scrollBy(delta: number, behavior?: ScrollBehavior): void {
        this.#core.scrollBy(delta, behavior === undefined ? {} : { behavior });
    }

    /** Scroll to the list's end. */
    scrollToEnd(behavior?: ScrollBehavior): void {
        this.#core.scrollToEnd(behavior === undefined ? {} : { behavior });
    }

    /** Stop a scroll under way. */
    cancelScroll(): void {
        this.#core.cancelScroll();
    }

    /** Read the measured items, which a later virtualizer takes as its initial measurements. */
    snapshot(): readonly VirtualItem[] {
        return this.#core.takeSnapshot();
    }
}

/** Add up the sizes of some items. */
function sizeOf(items: readonly VirtualItem[]): number {
    return items.reduce((total, item) => total + item.size, 0);
}

/** Read the run of items with consecutive indexes around the first one at or past an index. */
function runOf(items: readonly VirtualItem[], index: number): readonly VirtualItem[] {
    // find the item at the index, then the items that follow on from it either way
    const at = items.findIndex((item) => item.index >= index);
    if (at === -1) {
        return [];
    }
    let [start, end] = [at, at + 1];
    while (start > 0 && nth(items, start - 1).index === nth(items, start).index - 1) {
        start -= 1;
    }
    while (end < items.length && nth(items, end).index === nth(items, end - 1).index + 1) {
        end += 1;
    }

    return items.slice(start, end);
}

/** Build the indexes a virtualizer renders: its range's, then the persisted ones out of it. */
function rangeOf(options: VirtualizerOptions): (range: VirtualRange) => number[] {
    // read the persisted indexes as they stand
    const extract = options.rangeExtractor ?? virtual.defaultRangeExtractor;
    const persisted = options.persisted?.() ?? [];
    if (persisted.length === 0) {
        return extract;
    }

    // add each persisted index the range leaves out, in order
    return (range) =>
        [...new Set([...extract(range), ...persisted])].toSorted((left, right) => left - right);
}

/** Read the engine's settings from a virtualizer's options as they stand. */
function settingsOf(options: VirtualizerOptions) {
    return { ...fixedOf(options), ...reactiveOf(options) };
}

/** Measure an item's element, one that is not shown keeping the size it had or its estimate. */
function measureShown(
    element: Element,
    entry: ResizeObserverEntry | undefined,
    core: Parameters<typeof virtual.measureElement<Element>>[2],
): number {
    // take a size the element has
    const size = virtual.measureElement(element, entry, core);
    if (size !== 0) {
        return size;
    }
    // read an empty one again
    else if (element instanceof HTMLElement && element.getClientRects().length > 0) {
        return core.options.horizontal ? element.offsetWidth : element.offsetHeight;
    }
    // keep the last size of a hidden one
    else {
        const index = core.indexFromElement(element);
        const known = core.itemSizeCache.get(core.options.getItemKey(index));

        return known ?? core.options.estimateSize(index);
    }
}

/** Some of the engine's settings, such as those its options give or the room before an item. */
type VirtualizerSettings = Partial<ReturnType<typeof settingsOf> & { scrollPaddingStart: number }>;

/** Read the settings a virtualizer's options give as plain values, which never change. */
function fixedOf(options: VirtualizerOptions) {
    return {
        horizontal: options.orientation === "horizontal",
        laneAssignmentMode: options.laneAssignment ?? "estimate",
        gap: options.gap ?? 0,
        overscan: options.overscan ?? OVERSCAN,
        scrollPaddingEnd: options.scrollPaddingEnd ?? 0,
        anchorTo: options.anchorTo ?? "start",
        followOnAppend: options.followOnAppend ?? false,
        // measure resized items in the next frame, as a list growing its scroll element resizes it
        useAnimationFrameWithResizeObserver: true,
        ...(options.scrollEndThreshold === undefined
            ? {}
            : { scrollEndThreshold: options.scrollEndThreshold }),
        ...(options.initialRect === undefined ? {} : { initialRect: options.initialRect }),
        ...(options.initialOffset === undefined ? {} : { initialOffset: options.initialOffset }),
        ...(options.initialMeasurements === undefined
            ? {}
            : { initialMeasurementsCache: [...options.initialMeasurements] }),
    };
}

/** Read the settings a virtualizer's options give as accessors, which may change or still load. */
function reactiveOf(options: VirtualizerOptions) {
    return {
        count: options.count(),
        estimateSize: options.estimateSize(),
        lanes: options.lanes?.() ?? 1,
        getItemKey: options.itemKey?.() ?? virtual.defaultKeyExtractor,
        rangeExtractor: rangeOf(options),
        paddingStart: options.paddingStart?.() ?? 0,
        paddingEnd: options.paddingEnd?.() ?? 0,
        scrollMargin: options.scrollMargin?.() ?? 0,
        enabled: options.isEnabled?.() ?? true,
        isRtl: options.direction?.() === "rtl",
    };
}
