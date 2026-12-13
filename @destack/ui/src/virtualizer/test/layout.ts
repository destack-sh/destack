import { onTestFinished } from "@destack/test";

/** The properties the test DOM reads an element's size and its scroll size from. */
const SIZES = [
    [HTMLElement.prototype, "clientHeight", "client"],
    [HTMLElement.prototype, "clientWidth", "client"],
    [Element.prototype, "scrollHeight", "scroll"],
    [Element.prototype, "scrollWidth", "scroll"],
] as const;

/** The properties a virtualizer measures a rendered item's size from. */
const ITEM_SIZES = ["offsetHeight", "offsetWidth"] as const;

/** Give every element a size and a scroll size in pixels, which the test DOM does not lay out. */
export function layOutElements(size: { readonly client: number; readonly scroll: number }): void {
    // stand in for the layout until the test ends
    const before = SIZES.map(([prototype, name]) =>
        Object.getOwnPropertyDescriptor(prototype, name),
    );
    for (const [prototype, name, kind] of SIZES) {
        Object.defineProperty(prototype, name, { configurable: true, get: () => size[kind] });
    }

    // restore each property once the test finishes
    onTestFinished(() => {
        SIZES.forEach(([prototype, name], index) => {
            const descriptor = before[index];
            if (descriptor !== undefined) {
                Object.defineProperty(prototype, name, descriptor);
            }
        });
    });
}

/** Give each rendered item a size in pixels by its `data-index`, until the test ends. */
export function layOutItems(size: (index: number) => number): void {
    // stand in for the item's layout, which the test DOM leaves at zero
    const before = ITEM_SIZES.map((name) =>
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
    );
    for (const name of ITEM_SIZES) {
        Object.defineProperty(HTMLElement.prototype, name, {
            configurable: true,
            get(this: HTMLElement) {
                const index = this.dataset["index"];

                return index === undefined ? 0 : size(Number(index));
            },
        });
    }

    // restore each property once the test finishes
    onTestFinished(() => {
        ITEM_SIZES.forEach((name, index) => {
            const descriptor = before[index];
            if (descriptor !== undefined) {
                Object.defineProperty(HTMLElement.prototype, name, descriptor);
            }
        });
    });
}
