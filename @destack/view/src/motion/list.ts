import { type Accessor, createSignal } from "solid-js";
import { createEffect } from "../solid/effect.ts";

/** Wait until the running motions of an element end. */
export async function settleMotions(element: Element): Promise<void> {
    await Promise.allSettled(element.getAnimations().map(({ finished }) => finished));
}

/** An item of a list that joins or leaves it, until the motions of its element end. */
interface ItemMotion {
    /** Whether it joins or leaves. */
    readonly kind: "join" | "leave";
}

/** An item of a list, with its motion while it has one. */
interface ItemEntry<Item> {
    /** The item, its last value while it leaves. */
    readonly item: Item;
    /** Its motion, absent while it stands. */
    readonly motion: ItemMotion | undefined;
}

/** The items of a list by key, each drawn until the motions of its leaving end. */
export class ListTransition<Item> {
    /** The items to draw, the leaving ones at their places. */
    readonly items: Accessor<readonly Item[]>;
    /** The entries by key, in order. */
    readonly #entries: Accessor<ReadonlyMap<string, ItemEntry<Item>>>;
    /** The elements by key. */
    readonly #elements = new Map<string, Element>();

    /** Follow a list, whose first items stand at once. */
    constructor(list: Accessor<readonly Item[]>, keyOf: (item: Item) => string) {
        // draw the list anew from what it drew before
        const [entries, setEntries] = createSignal<ReadonlyMap<string, ItemEntry<Item>>>(
            (before) => ListTransition.#next(list(), keyOf, before),
            { ownedWrite: true },
        );
        this.#entries = entries;
        this.items = () => [...entries().values()].map(({ item }) => item);

        // end each motion with those of its element
        const end = (key: string, motion: ItemMotion) =>
            setEntries((last) => {
                // leave a later motion of the item alone
                const entry = last.get(key);
                if (entry?.motion !== motion) {
                    return last;
                }

                return motion.kind === "leave"
                    ? new Map([...last].filter(([each]) => each !== key))
                    : new Map(last).set(key, { ...entry, motion: undefined });
            });
        createEffect(entries, (all, before) => {
            // wait for the motions that begin
            for (const [key, { motion }] of all) {
                if (motion !== undefined && before?.get(key)?.motion !== motion) {
                    const element = this.#elements.get(key);
                    const settled = element === undefined ? undefined : settleMotions(element);
                    Promise.resolve(settled)
                        .then(() => end(key, motion))
                        .catch(reportError);
                }
            }

            // forget the elements of the items that left
            for (const key of this.#elements.keys()) {
                if (!all.has(key)) {
                    this.#elements.delete(key);
                }
            }
        });
    }

    /** Read whether an item joins or leaves, absent while it stands. */
    motion(key: string): "join" | "leave" | undefined {
        return this.#entries().get(key)?.motion?.kind;
    }

    /** Read the attributes of the element that draws an item. */
    attributes(key: string) {
        const isLeaving = this.motion(key) === "leave";

        return {
            /** Register the element, whose motions end the item's. */
            ref: (element: Element) => void this.#elements.set(key, element),
            /** Refuse input while the item leaves. */
            inert: isLeaving,
            /** Mark the element of an item that leaves. */
            "data-leaving": isLeaving ? "" : undefined,
        };
    }

    /** Draw a list after another: its items, then the missing ones at their former places. */
    static #next<Item>(
        list: readonly Item[],
        keyOf: (item: Item) => string,
        before: ReadonlyMap<string, ItemEntry<Item>> | undefined,
    ): ReadonlyMap<string, ItemEntry<Item>> {
        // join the new items and those that come back
        const next = list.map((item): [string, ItemEntry<Item>] => {
            // read its last entry
            const key = keyOf(item);
            const last = before?.get(key);
            const isJoining =
                before !== undefined && (last === undefined || last.motion?.kind === "leave");

            return [key, { item, motion: isJoining ? { kind: "join" } : last?.motion }];
        });

        // leave the missing ones, going on with a leaving that began
        const present = new Set(next.map(([key]) => key));
        for (const [index, [key, last]] of [...(before ?? [])].entries()) {
            if (!present.has(key)) {
                const motion: ItemMotion =
                    last.motion?.kind === "leave" ? last.motion : { kind: "leave" };
                next.splice(index, 0, [key, { ...last, motion }]);
            }
        }

        return new Map(next);
    }
}
