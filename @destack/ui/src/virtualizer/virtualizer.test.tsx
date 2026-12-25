import { nth } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { createMemo, createRoot, createSignal, flush } from "@destack/view";
import { Virtualizer, type VirtualizerOptions } from "./virtualizer.ts";

/** The height of the test viewport, in pixels. */
const VIEWPORT_HEIGHT = 100;

/** The height of each test item, in pixels. */
const ITEM_HEIGHT = 20;

/** Estimate each test item at its height. */
function estimateItem(): number {
    return ITEM_HEIGHT;
}

/** Make a scrolling element of the test viewport's height, which the test DOM does not lay out. */
function viewport(): HTMLElement {
    const element = document.createElement("div");
    Object.defineProperty(element, "clientHeight", { value: VIEWPORT_HEIGHT });
    Object.defineProperty(element, "clientWidth", { value: VIEWPORT_HEIGHT });
    Object.defineProperty(element, "scrollHeight", { value: 100 * ITEM_HEIGHT });
    Object.defineProperty(element, "scrollWidth", { value: 100 * ITEM_HEIGHT });
    element.getBoundingClientRect = () =>
        DOMRect.fromRect({ width: VIEWPORT_HEIGHT, height: VIEWPORT_HEIGHT });
    document.body.append(element);
    onTestFinished(() => element.remove());

    return element;
}

/** Create a virtualizer over a hundred items scrolled by an element, disposed after the test. */
function createList(element: HTMLElement, options: Partial<VirtualizerOptions> = {}): Virtualizer {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return new Virtualizer({
            count: () => 100,
            estimateSize: () => estimateItem,
            scrollElement: () => element,
            ...options,
        });
    });
}

/** Read the first and last index of the items a virtualizer renders. */
function range(list: Virtualizer): readonly [number | undefined, number | undefined] {
    const items = list.items();

    return [items[0]?.index, items.at(-1)?.index];
}

test("render visible items with overscan", () => {
    // measure the top, then scroll twenty items down
    const element = viewport();
    const list = createList(element);
    flush();
    const top = range(list);
    element.scrollTop = 20 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();

    // the top shows items 0 to 4 and the scrolled view items 20 to 24, each with the overscan
    expect({ top, scrolled: range(list), height: list.totalSize() }).toEqual({
        top: [0, 12],
        scrolled: [12, 32],
        height: 100 * ITEM_HEIGHT,
    });
});

test("relayout on new estimates", () => {
    // estimate twenty-pixel items, then thirty
    const element = viewport();
    const [height, setHeight] = createSignal(ITEM_HEIGHT);
    const list = createRoot((dispose) => {
        onTestFinished(dispose);
        const estimate = createMemo(() => {
            const each = height();

            return () => each;
        });

        return new Virtualizer({
            count: () => 100,
            estimateSize: estimate,
            scrollElement: () => element,
        });
    });
    flush();
    const before = list.totalSize();
    setHeight(30);
    flush();

    expect([before, list.totalSize()]).toEqual([100 * ITEM_HEIGHT, 100 * 30]);
});

test("remeasure after new estimates", () => {
    // measure the first item at fifty pixels, then estimate the others at thirty
    const element = viewport();
    const [height, setHeight] = createSignal(ITEM_HEIGHT);
    const list = createRoot((dispose) => {
        onTestFinished(dispose);
        const estimate = createMemo(() => {
            const each = height();

            return () => each;
        });

        return new Virtualizer({
            count: () => 100,
            estimateSize: estimate,
            scrollElement: () => element,
        });
    });
    flush();
    const item = document.createElement("div");
    Object.defineProperty(item, "offsetHeight", { value: 50 });
    element.append(item);
    const first = list.items()[0];
    if (first === undefined) {
        throw new TypeError("the list rendered no first item");
    }
    item.setAttribute("data-index", String(list.itemAttributes(first)["data-index"]));
    createRoot((dispose) => {
        onTestFinished(dispose);
        list.measure(() => item);
    });
    flush();
    const before = list.totalSize();
    setHeight(30);
    flush();

    expect([before, list.totalSize()]).toEqual([50 + 99 * ITEM_HEIGHT, 50 + 99 * 30]);
});

test("measure an item that mounts as the list scrolls", () => {
    // scroll twenty items down, then mount a taller item above the view before the scroll ends
    const element = viewport();
    const list = createList(element);
    flush();
    element.scrollTop = 20 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();
    const item = document.createElement("div");
    Object.defineProperty(item, "offsetHeight", { value: 50 });
    item.dataset["index"] = "15";
    element.append(item);
    createRoot((dispose) => {
        onTestFinished(dispose);
        list.measure(() => item);
    });
    flush();

    // expect its size at once, and the view to stay at its items
    expect({
        isScrolling: list.isScrolling(),
        size: list.sizeOf(15),
        scrollTop: element.scrollTop,
    }).toEqual({ isScrolling: true, size: 50, scrollTop: 21 * ITEM_HEIGHT + 10 });
});

test("leave an item unmeasured as the list scrolls smoothly past it", () => {
    // scroll twenty items on the way to the fiftieth, then mount a taller item above the view
    const element = viewport();
    const list = createList(element);
    flush();
    list.scrollToIndex(50, { align: "start", behavior: "smooth" });
    element.scrollTop = 20 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();
    const item = document.createElement("div");
    Object.defineProperty(item, "offsetHeight", { value: 50 });
    item.dataset["index"] = "15";
    element.append(item);
    createRoot((dispose) => {
        onTestFinished(dispose);
        list.measure(() => item);
    });
    flush();

    // expect no size, and the scroll to stay on its way
    expect({
        isScrolling: list.isScrolling(),
        size: list.sizeOf(15),
        scrollTop: element.scrollTop,
    }).toEqual({ isScrolling: true, size: undefined, scrollTop: 20 * ITEM_HEIGHT });
});

test("wait for the element", () => {
    // start without an element, then attach one and shrink the list
    const element = viewport();
    const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined);
    const [count, setCount] = createSignal(100);
    const list = createRoot((dispose) => {
        onTestFinished(dispose);

        return new Virtualizer({
            count,
            estimateSize: () => estimateItem,
            scrollElement: scroller,
        });
    });
    flush();
    const detached = range(list);
    setScroller(element);
    setCount(3);
    flush();

    expect({ detached, attached: range(list), height: list.totalSize() }).toEqual({
        detached: [undefined, undefined],
        attached: [0, 2],
        height: 3 * ITEM_HEIGHT,
    });
});

test("reserve room out of view", () => {
    // scroll twenty items down and read the room around the rendered ones
    const element = viewport();
    const list = createList(element);
    flush();
    element.scrollTop = 20 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();

    expect({ spacers: list.spacers(), offset: list.scrollOffset() }).toEqual({
        spacers: { before: 12 * ITEM_HEIGHT, after: (100 - 33) * ITEM_HEIGHT },
        offset: 20 * ITEM_HEIGHT,
    });
});

test("lay out lanes", () => {
    // put a hundred items in four lanes, four pixels apart
    const element = viewport();
    const list = createList(element, { lanes: () => 4, gap: 4, overscan: 0 });
    flush();
    const first = list.items().slice(0, 5);

    expect({
        places: first.map((item) => [item.index, item.lane, item.start]),
        height: list.totalSize(),
    }).toEqual({
        places: [
            [0, 0, 0],
            [1, 1, 0],
            [2, 2, 0],
            [3, 3, 0],
            [4, 0, ITEM_HEIGHT + 4],
        ],
        height: 25 * ITEM_HEIGHT + 24 * 4,
    });
});

test("run horizontally", () => {
    const element = viewport();
    const list = createList(element, { orientation: "horizontal", overscan: 0 });
    flush();

    expect({
        range: range(list),
        at: list.itemAt(3 * ITEM_HEIGHT + 1)?.index,
        offset: list.offsetOf(10, "start"),
    }).toEqual({ range: [0, 4], at: 3, offset: 10 * ITEM_HEIGHT });
});

test("scroll an item into view", () => {
    // scroll to the fiftieth item's start, then to the end
    const element = viewport();
    const list = createList(element, { overscan: 0 });
    flush();
    list.scrollToIndex(50, { align: "start" });
    const top = element.scrollTop;
    const isAtEndBefore = list.isAtEnd();
    list.scrollToEnd();
    element.dispatchEvent(new Event("scroll"));
    flush();

    expect({
        top,
        isAtEndBefore,
        end: element.scrollTop,
        distance: list.distanceFromEnd(),
    }).toEqual({
        top: 50 * ITEM_HEIGHT,
        isAtEndBefore: false,
        end: 100 * ITEM_HEIGHT - VIEWPORT_HEIGHT,
        distance: 0,
    });
});

test("render only while enabled", () => {
    const element = viewport();
    const [isEnabled, setEnabled] = createSignal(false);
    const list = createList(element, { isEnabled, overscan: 0 });
    flush();
    const disabled = range(list);
    setEnabled(true);
    flush();

    expect({ disabled, enabled: range(list) }).toEqual({
        disabled: [undefined, undefined],
        enabled: [0, 4],
    });
});

test("keep the estimate of an item that is not shown", () => {
    // render the first item in a closed popover, which has no box
    const list = createList(viewport());
    const item = document.createElement("div");
    item.dataset["index"] = "0";
    item.getClientRects = () => Object.assign([], { item: () => null });
    document.body.append(item);
    onTestFinished(() => item.remove());
    createRoot((dispose) => {
        onTestFinished(dispose);
        list.measure(() => item);
    });
    flush();

    expect([list.items()[0]?.size, list.totalSize()]).toEqual([ITEM_HEIGHT, 100 * ITEM_HEIGHT]);
});

test("reuse measurements", () => {
    // resize the first item, then start a second virtualizer from the first one's snapshot
    const element = viewport();
    const list = createList(element, { overscan: 0 });
    flush();
    list.resize(0, 3 * ITEM_HEIGHT);
    flush();
    const restored = createList(viewport(), { overscan: 0, initialMeasurements: list.snapshot() });
    flush();

    expect({
        first: list.items()[0]?.size,
        height: list.totalSize(),
        restored: restored.items()[1]?.start,
    }).toEqual({
        first: 3 * ITEM_HEIGHT,
        height: 102 * ITEM_HEIGHT,
        restored: 3 * ITEM_HEIGHT,
    });
});

test("shift the items while a touch pulls the list past its start", () => {
    // pull the list down, then add ten items before the others
    const element = viewport();
    const [first, setFirst] = createSignal(10);
    const list = createList(element, {
        overscan: 0,
        anchorTo: "end",
        count: () => 110 - first(),
        itemKey: () => {
            const start = first();

            return (index) => start + index;
        },
    });
    flush();
    element.scrollTop = -10;
    element.dispatchEvent(new Event("scroll"));
    flush();
    const before = list.shift();
    setFirst(0);
    flush();
    const pulled = { shift: list.shift(), scrollTop: element.scrollTop };

    // let the list go
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
    flush();

    expect({ before, pulled, after: [list.shift(), element.scrollTop] }).toEqual({
        before: 0,
        pulled: { shift: 10 * ITEM_HEIGHT, scrollTop: -10 },
        after: [0, 10 * ITEM_HEIGHT],
    });
});

test("stay at the row in view as items come before it", () => {
    // add ten items before the others at the start, then ten more once scrolled
    const element = viewport();
    const [first, setFirst] = createSignal(20);
    const list = createList(element, {
        overscan: 0,
        count: () => 120 - first(),
        itemKey: () => {
            const start = first();

            return (index) => start + index;
        },
    });
    flush();
    setFirst(10);
    flush();
    const atStart = { scrollTop: element.scrollTop, key: list.items()[0]?.key };
    element.scrollTop = 5 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();
    setFirst(0);
    flush();

    expect({
        atStart,
        scrolled: { scrollTop: element.scrollTop, key: list.items()[0]?.key },
    }).toEqual({
        atStart: { scrollTop: 0, key: 10 },
        scrolled: { scrollTop: 15 * ITEM_HEIGHT, key: 15 },
    });
});

test.each([
    {
        name: "the row in view moves after the others",
        keys: (keys: number[]) => [...keys.filter((key) => key !== 50), 50],
        top: 50,
    },
    {
        name: "the row in view moves before the others",
        keys: (keys: number[]) => [50, ...keys.filter((key) => key !== 50)],
        top: 50,
    },
    {
        name: "the row in view replaces the first",
        keys: (keys: number[]) => [50, ...keys.filter((key) => key !== 50 && key !== 0)],
        top: 50,
    },
    {
        name: "the row after moves before the others",
        keys: (keys: number[]) => [51, ...keys.filter((key) => key !== 51)],
        top: 51,
    },
])("stay in place as $name", ({ keys: move, top }) => {
    // scroll to the fiftieth item, then move a row as one more comes at the end
    const element = viewport();
    const [keys, setKeys] = createSignal(Array.from({ length: 100 }, (_, index) => index));
    createList(element, {
        overscan: 0,
        count: () => keys().length,
        itemKey: () => {
            const known = keys();

            return (index) => nth(known, index);
        },
    });
    flush();
    element.scrollTop = 50 * ITEM_HEIGHT;
    element.dispatchEvent(new Event("scroll"));
    flush();
    setKeys([...move(keys()), 100]);
    flush();

    expect(element.scrollTop).toBe(top * ITEM_HEIGHT);
});

test("render persisted items", () => {
    // persist the ninetieth item, then read the rendered indexes and the room around the run
    const element = viewport();
    const list = createList(element, { overscan: 0, persisted: () => [90] });
    flush();

    expect({
        indexes: list.items().map((item) => item.index),
        spacers: list.spacers(),
    }).toEqual({
        indexes: [0, 1, 2, 3, 4, 90],
        spacers: { before: 0, after: 94 * ITEM_HEIGHT },
    });
});
