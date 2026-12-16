import {
    type Accessor,
    createEffect,
    createMemo,
    createProjection,
    createSignal,
    getOwner,
    isHydrating,
    isServer,
    onCleanup,
    onSettled,
    runWithOwner,
    untrack,
} from "@destack/view";
import { inDocumentOrder, isInOrder, observeDocumentOrder } from "./order.ts";

/** A section of a collection: its items under an optional heading. */
export interface CollectionSection<Item> {
    /** The key of the section. */
    readonly key: string;
    /** The heading shown above the section's items, none when absent. */
    readonly label?: string | undefined;
    /** The items of the section in order. */
    readonly items: readonly Item[];
}

/** The sections of a collection and how it reads the key, text and availability of each item. */
export interface CollectionOptions<Item> {
    /** The sections in order, pending while an async read of them is. */
    readonly sections: Accessor<readonly CollectionSection<Item>[]>;
    /** Read the key of an item, unique in the collection. */
    readonly key: (item: Item) => string;
    /** Read the text of an item, which typeahead matches. */
    readonly text: (item: Item) => string;
    /** Report whether an item is unavailable, every item available by default. */
    readonly isDisabled?: (item: Item) => boolean;
}

/** The items of a collection laid out for lookups by key and by place. */
interface CollectionIndex<Item> {
    /** The sections in order. */
    readonly sections: readonly CollectionSection<Item>[];
    /** The keys of every item in order. */
    readonly keys: readonly string[];
    /** The item of each key. */
    readonly items: ReadonlyMap<string, Item>;
    /** The place of each key among every item. */
    readonly places: ReadonlyMap<string, number>;
}

/** The items of a collection component in order by key. */
export class Collection<Item> {
    /** How the collection reads each item. */
    readonly #options: CollectionOptions<Item>;
    /** The items laid out by key and place, pending while the sections are. */
    readonly #index: Accessor<CollectionIndex<Item>>;
    /** Whether each key has an item, which only the keys that come or go read anew. */
    readonly #members: Readonly<Record<string, boolean>>;

    /** Lay out a collection's sections by key and place. */
    constructor(options: CollectionOptions<Item>) {
        // lay the items out by key and place, tracking section membership without per-item key reads
        this.#options = options;
        this.#index = createMemo(
            () => {
                const sections = options.sections();

                return untrack(() => layOut(sections, options.key));
            },
            {
                equals: isSameIndex,
            },
        );

        // mark each key, so a change reruns only the items that come or go
        let previous: ReadonlyMap<string, number> | undefined;
        this.#members = createProjection<Record<string, boolean>>((draft) => {
            // update only the keys that entered or left since the previous layout
            const places = this.#index().places;
            if (previous !== undefined) {
                for (const name of previous.keys()) {
                    if (!places.has(name)) {
                        delete draft[name];
                    }
                }
            }
            for (const name of places.keys()) {
                if (previous === undefined || !previous.has(name)) {
                    draft[name] = true;
                }
            }
            previous = places;
        }, {});
    }

    /** The sections in order. */
    sections(): readonly CollectionSection<Item>[] {
        return this.#index().sections;
    }

    /** The keys of every item in order. */
    keys(): readonly string[] {
        return this.#index().keys;
    }

    /** The number of items. */
    size(): number {
        return this.#index().keys.length;
    }

    /** Report whether an item has a key. */
    has(key: string): boolean {
        return this.#members[key] === true;
    }

    /** Read the item of a key, undefined for a key of no item. */
    item(key: string): Item | undefined {
        return this.#index().items.get(key);
    }

    /** Read the place of a key among every item, undefined for a key of no item. */
    index(key: string): number | undefined {
        return this.#index().places.get(key);
    }

    /** Read the key at a place among every item, undefined past the ends. */
    at(index: number): string | undefined {
        return this.#index().keys[index];
    }

    /** Read the key of an item. */
    keyOf(item: Item): string {
        return this.#options.key(item);
    }

    /** Read the text of a key's item, which typeahead matches, empty for a key of no item. */
    text(key: string): string {
        const item = this.item(key);

        return item === undefined ? "" : this.#options.text(item);
    }

    /** Report whether a key's item is unavailable, or no item has the key. */
    isDisabled(key: string): boolean {
        const item = this.item(key);

        return item === undefined || this.#options.isDisabled?.(item) === true;
    }
}

/** The items child components add as they mount, in the order of their elements. */
export class CollectionBuilder<Item> {
    /** The mounts so far, only appended to, so a snapshot of their first stays as it was. */
    #mounts: CollectionMount<Item>[] = [];
    /** The number of mounts unmounted since. */
    #unmounted = 0;
    /** The current mounted items, appended in place and rebuilt on removal or reorder. */
    #items: Item[] = [];
    /** The latest item of each key when keyed, updated alongside the item list. */
    readonly #byKey = new Map<string, Item>();
    /** Whether the incremental list and key map need a rebuild from mounts before the next read. */
    #isDirty = false;
    /** The latest version, which a server and a hydrating page read, whose signals stand still. */
    #version = 0;
    /** The version of the frame on screen. */
    readonly #shown: Accessor<number>;
    /** Replace the version. */
    readonly #show: (version: number) => void;
    /** Read an item's element, the items staying in mount order without one. */
    readonly #element: ((item: Item) => Element | undefined) | undefined;
    /** Read an item's key, the latest item of a key standing for it, as a move remounts. */
    readonly #key: ((item: Item) => string) | undefined;
    /** The reactive owner that created this builder, which owns deferred ordering callbacks. */
    readonly #owner = getOwner();
    /** The immutable item list cached for the latest read version. */
    #layout: { readonly version: number; readonly items: readonly Item[] } | undefined;
    /** Whether an order of the items waits for the render to settle. */
    #isOrdering = false;
    /** Whether a mount lacked a connected element when added, requiring one settled refresh. */
    #hadUnconnected = false;

    /** Start without items, ordering them by their elements and replacing them by their keys. */
    constructor(element?: (item: Item) => Element | undefined, key?: (item: Item) => string) {
        // start without items
        const [shown, show] = createSignal(0, { ownedWrite: true });
        this.#shown = shown;
        this.#show = show;
        this.#element = element;
        this.#key = key;

        // order the items again as their elements move, after Base UI's CompositeList
        if (element !== undefined) {
            createEffect(
                () => this.items().flatMap((item) => element(item) ?? []),
                (elements) =>
                    observeDocumentOrder(elements, () => {
                        this.#isDirty = true;
                        this.#change();
                    }),
            );
        }
    }

    /** List the items in the order of their elements in the document, else in mount order. */
    items(): readonly Item[] {
        // return the cached immutable copy for the current version
        const version = this.#read();
        if (this.#layout?.version === version) {
            return this.#layout.items;
        }
        const items = [...this.#items];
        this.#layout = { version, items };

        return items;
    }

    /** Read the number of items. */
    size(): number {
        this.#read();

        return this.#items.length;
    }

    /** Read the latest item of a key, none for a key of none. */
    item(key: string): Item | undefined {
        this.#read();

        return this.#byKey.get(key);
    }

    /** Add an item until the component adding it unmounts, returning its place among the items. */
    add(item: Item): Accessor<number> {
        // append in O(1), marking dirty only on key replacement or out-of-order element mount
        const mount = { item, isMounted: true };
        this.#mounts.push(mount);
        if (!this.#isDirty) {
            const element = this.#element;
            const isOutOfOrder =
                element !== undefined &&
                untrack(() => {
                    // compare against the last item's element without tracking reactive getters
                    const previous = this.#items.at(-1);
                    const previousElement = previous === undefined ? undefined : element(previous);
                    const nextElement = element(item);

                    return (
                        previousElement !== undefined &&
                        nextElement !== undefined &&
                        (previousElement.compareDocumentPosition(nextElement) &
                            Node.DOCUMENT_POSITION_FOLLOWING) ===
                            0
                    );
                });
            if (isOutOfOrder) {
                this.#isDirty = true;
            } else if (this.#key === undefined) {
                this.#items.push(item);
            } else {
                const name = this.#key(item);
                if (this.#byKey.has(name)) {
                    this.#isDirty = true;
                } else {
                    this.#byKey.set(name, item);
                    this.#items.push(item);
                }
            }
        }
        this.#change();
        onCleanup(() => {
            // mark it unmounted
            mount.isMounted = false;
            this.#unmounted += 1;

            // drop the unmounted ones once they are half of all
            if (this.#unmounted * 2 > this.#mounts.length) {
                this.#mounts = this.#mounts.filter((each) => each.isMounted);
                this.#unmounted = 0;
            }

            // mark for rebuild and notify readers immediately
            this.#isDirty = true;
            this.#change();
        });

        // order the items once their elements stand in the document, scheduled on the builder's owner
        const element = this.#element;
        if (element !== undefined && !isServer) {
            if (untrack(() => element(item)?.isConnected !== true)) {
                this.#hadUnconnected = true;
            }
            if (!this.#isOrdering) {
                this.#isOrdering = true;
                runWithOwner(this.#owner, () => {
                    onSettled(() => {
                        // sort when an item mounted before its element connected or landed out of order
                        this.#isOrdering = false;
                        const wasUnconnected = this.#hadUnconnected;
                        this.#hadUnconnected = false;
                        untrack(() => this.#sync());
                        const isInDocument = this.#items.every(
                            (each) => element(each)?.isConnected === true,
                        );
                        if (
                            wasUnconnected ||
                            !isInDocument ||
                            !isInOrder(this.#items.flatMap((each) => element(each) ?? []))
                        ) {
                            this.#items = [...inDocumentOrder(this.#items, element)];
                            this.#change();
                        }
                    });
                });
            }
        }

        return () => this.items().indexOf(item);
    }

    /** Bump the version and notify readers immediately. */
    #change(): void {
        this.#version += 1;
        if (!isServer) {
            this.#show(this.#version);
        }
    }

    /** Subscribe to changes and ensure the incremental index is current. */
    #read(): number {
        // read the reactive version and rebuild only when dirty
        const shown = this.#shown();
        const version = isServer || isHydrating() ? this.#version : shown;
        this.#sync();

        return version;
    }

    /** Rebuild the incremental item list and key map from mounts when dirty. */
    #sync(): void {
        // skip when the incremental index is already current
        if (!this.#isDirty) {
            return;
        }
        this.#isDirty = false;

        // collect mounted items, keeping the latest per key when keyed
        const key = this.#key;
        this.#byKey.clear();
        let items: Item[] = [];
        for (const mount of this.#mounts) {
            if (mount.isMounted) {
                items.push(mount.item);
            }
        }
        if (key !== undefined) {
            for (const item of items) {
                this.#byKey.set(key(item), item);
            }
            items = items.filter((item) => this.#byKey.get(key(item)) === item);
        }

        // sort by document order when elements are provided
        const element = this.#element;
        if (element !== undefined) {
            items = [...inDocumentOrder(items, element)];
        }
        this.#items = items;
    }
}

/** One mount of an item. */
interface CollectionMount<Item> {
    /** The item. */
    readonly item: Item;
    /** Whether the component that added it is still mounted. */
    isMounted: boolean;
}

/** Report whether two layouts have the same sections, each with the same items in order. */
function isSameIndex<Item>(one: CollectionIndex<Item>, other: CollectionIndex<Item>): boolean {
    return (
        one.sections.length === other.sections.length &&
        one.sections.every((section, index) => {
            const next = other.sections[index];

            return (
                section.key === next?.key &&
                section.label === next.label &&
                section.items.length === next.items.length &&
                section.items.every((item, place) => item === next.items[place])
            );
        })
    );
}

/** Lay sections out by key and place. */
function layOut<Item>(
    sections: readonly CollectionSection<Item>[],
    key: (item: Item) => string,
): CollectionIndex<Item> {
    // number every item across the sections
    const keys: string[] = [];
    const items = new Map<string, Item>();
    const places = new Map<string, number>();
    for (const section of sections) {
        for (const item of section.items) {
            // refuse a key another item has
            const name = key(item);
            if (places.has(name)) {
                throw new TypeError(`two items of a collection have the key '${name}'`);
            }

            // place the item after every earlier one
            places.set(name, keys.length);
            items.set(name, item);
            keys.push(name);
        }
    }

    return { sections, keys, items, places };
}
