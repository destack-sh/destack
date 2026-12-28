import {
    type Accessor,
    createMemo,
    createProjection,
    createRoot,
    createSignal,
    getOwner,
    isHydrating,
    isServer,
    onCleanup,
    onSettled,
    type Owner,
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
    /** Read the first item without laying out the others, else from the layout. */
    readonly first?: () => Item | undefined;
    /** Read the item of a key without laying out the others, else from the layout by its key. */
    readonly item?: (key: string) => Item | undefined;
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
    /** Read the first item. */
    readonly #first: () => Item | undefined;
    /** Read the item of a key, following that key alone. */
    readonly #item: (key: string) => Item | undefined;

    /** Lay out a collection's sections by key and place. */
    constructor(options: CollectionOptions<Item>) {
        // lay the items out by key and place, tracking section membership without per-item key reads
        this.#options = options;
        this.#index = createMemo(
            (previous: CollectionIndex<Item> | undefined) => {
                // keep the earlier layout while its sections stand the same
                const sections = options.sections();
                if (previous !== undefined && isSameSections(previous.sections, sections)) {
                    return previous;
                }

                return untrack(() => layOut(sections, options.key));
            },
            { name: "collection layout", lazy: true },
        );

        // read single items as the owner does, else from the layout
        this.#first = options.first ?? this.#firstOf(this.#index);
        this.#item = options.item ?? this.#itemOf(this.#index);
    }

    /** Follow the first item of a layout alone. */
    #firstOf(index: Accessor<CollectionIndex<Item>>): () => Item | undefined {
        return createMemo(
            () => {
                const { keys, items } = index();
                const key = keys[0];

                return key === undefined ? undefined : items.get(key);
            },
            { name: "collection first", lazy: true },
        );
    }

    /** Follow each key of a layout apart, revising only the keys whose item changed. */
    #itemOf(index: Accessor<CollectionIndex<Item>>): (key: string) => Item | undefined {
        // revise the keys that changed since the previous layout
        let previous: ReadonlyMap<string, Item> = new Map();
        const revisions = createProjection<Record<string, number>>(
            (draft) => {
                // drop the keys gone from the layout
                const items = index().items;
                for (const name of previous.keys()) {
                    if (!items.has(name)) {
                        delete draft[name];
                    }
                }

                // revise the keys whose item came or changed
                for (const [name, item] of items) {
                    if (previous.get(name) !== item) {
                        draft[name] = (draft[name] ?? 0) + 1;
                    }
                }
                previous = items;
            },
            {},
            { name: "collection keys" },
        );

        // read an item by following its key's revision
        return (key) => (revisions[key] === undefined ? undefined : untrack(index).items.get(key));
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

    /** Read the first item's key when it is available, without laying out the others. */
    head(): string | undefined {
        const item = this.#first();

        return item === undefined || this.#options.isDisabled?.(item) === true
            ? undefined
            : this.#options.key(item);
    }

    /** Report whether an item has a key. */
    has(key: string): boolean {
        return this.#item(key) !== undefined;
    }

    /** Read the item of a key, undefined for a key of no item. */
    item(key: string): Item | undefined {
        return this.#item(key);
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
    /** The mounted items of each key in mount order, the last standing for the key. */
    readonly #mountsByKey = new Map<string, Item[]>();
    /** The signal of each key with readers, which only those readers follow. */
    readonly #keys = new Map<string, CollectionKey<Item>>();
    /** Whether the incremental list and key map need a rebuild from mounts before the next read. */
    #isDirty = false;
    /** The latest version, which a server and a hydrating page read, whose signals stand still. */
    #version = 0;
    /** The version of the frame on screen. */
    readonly #shown: Accessor<number>;
    /** Replace the version. */
    readonly #show: (version: number) => void;
    /** The first item, which changes far less often than the version. */
    readonly #first: Accessor<Item | undefined>;
    /** The first item as last written, which reads see before the signal's write lands. */
    #leader: Item | undefined;
    /** Replace the first item. */
    readonly #setFirst: (next: () => Item | undefined) => void;
    /** Read an item's element, the items staying in mount order without one. */
    readonly #element: ((item: Item) => Element | undefined) | undefined;
    /** Read an item's key, the latest item of a key standing for it, as a move remounts. */
    readonly #key: ((item: Item) => string) | undefined;
    /** The builder's own reactive owner, which counts its hydration keys apart from the page's. */
    readonly #owner = createRoot(() => getOwner());
    /** The immutable item list cached for the latest read version. */
    #layout: { readonly version: number; readonly items: readonly Item[] } | undefined;
    /** Whether an order of the items waits for the render to settle. */
    #isOrdering = false;
    /** Whether a mount lacked a connected element when added, requiring one settled refresh. */
    #hadUnconnected = false;
    /** Stop watching the elements' order, which each settled render watches anew. */
    #unobserve: (() => void) | undefined;

    /** Start without items, ordering them by their elements and replacing them by their keys. */
    constructor(element?: (item: Item) => Element | undefined, key?: (item: Item) => string) {
        // start without items
        const [shown, show] = createSignal(0, { ownedWrite: true, name: "collection version" });
        const [first, setFirst] = createSignal<Item | undefined>(undefined, {
            ownedWrite: true,
            name: "collection first",
        });
        this.#shown = shown;
        this.#show = show;
        this.#first = first;
        this.#setFirst = setFirst;
        this.#element = element;
        this.#key = key;

        // stop watching the elements' order with the owner, which orders them as renders settle
        if (element !== undefined && getOwner() !== null) {
            onCleanup(() => this.#unobserve?.());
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

    /** Read the first item, which later mounts leave unchanged until the order settles. */
    first(): Item | undefined {
        // read the items on a server or a hydrating page, whose signals stand still
        if (isServer || isHydrating()) {
            this.#sync();

            return this.#items[0];
        }

        this.#first();

        return this.#leader;
    }

    /** Read the latest item of a key, following only that key when keyed. */
    item(key: string): Item | undefined {
        // read the key's own entry on a client
        if (this.#key !== undefined && !isServer && !isHydrating()) {
            this.#signal(key).read();

            return this.#mountsByKey.get(key)?.at(-1);
        }

        // read the items on a server or a hydrating page, whose signals stand still
        this.#read();

        return this.#byKey.get(key);
    }

    /** Add an item until the component adding it unmounts, returning its place among the items. */
    add(item: Item): Accessor<number> {
        // append in O(1), marking dirty only on key replacement or out-of-order element mount
        const mount = { item, isMounted: true, owner: getOwner() };
        this.#mounts.push(mount);
        this.#stand(item);
        this.#lead(item);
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
                // replace the first item by a remount of its key
                if (this.#byKey.has(name)) {
                    const first = this.#leader;
                    if (first !== undefined && this.#key(first) === name) {
                        this.#write(item);
                    }
                    this.#isDirty = true;
                } else {
                    this.#byKey.set(name, item);
                    this.#items.push(item);
                }
            }
        }
        this.#change();
        onCleanup(() => {
            // mark it unmounted, standing the key's previous item back in
            mount.isMounted = false;
            this.#leave(item);
            this.#unmounted += 1;

            // drop the unmounted ones once they are half of all
            if (this.#unmounted * 2 > this.#mounts.length) {
                this.#mounts = this.#mounts.filter((each) => each.isMounted);
                this.#unmounted = 0;
            }

            // mark for rebuild and notify readers immediately, leading with the next item after the first
            this.#isDirty = true;
            if (this.#leader === item) {
                this.#sync();
                this.#write(this.#items[0]);
            }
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
                        // order them, and again as boundaries show the others
                        this.#isOrdering = false;
                        this.#order(element);
                        this.#await(element);
                    });
                });
            }
        }

        return () => this.items().indexOf(item);
    }

    /** Order the items again once a boundary shows one it holds back, until all show. */
    #await(element: (item: Item) => Element | undefined): void {
        // find an item with a detached element
        const isShown = (mount: CollectionMount<Item>) => element(mount.item)?.isConnected === true;
        const held = this.#mounts.find((mount) => mount.isMounted && !isShown(mount));
        if (held === undefined) {
            return;
        }

        // settle with its component
        runWithOwner(held.owner, () => {
            onSettled(() => {
                if (isShown(held)) {
                    this.#order(element);
                    this.#await(element);
                }
            });
        });
    }

    /** Order the items as their elements stand in the document, then watch that order. */
    #order(element: (item: Item) => Element | undefined): void {
        // sort items out of order
        const wasUnconnected = this.#hadUnconnected;
        this.#hadUnconnected = false;
        untrack(() => this.#sync());
        const isInDocument = this.#items.every((each) => element(each)?.isConnected === true);
        if (
            wasUnconnected ||
            !isInDocument ||
            !isInOrder(this.#items.flatMap((each) => element(each) ?? []))
        ) {
            // stay unordered until all stand in the document
            this.#hadUnconnected = !isInDocument;
            this.#items = [...inDocumentOrder(this.#items, element)];
            this.#write(this.#items[0]);
            this.#change();
        }

        // order the items again as their elements move
        this.#observe(element);
    }

    /** Watch the settled elements' order, ordering the items again as they move. */
    #observe(element: (item: Item) => Element | undefined): void {
        this.#unobserve?.();
        this.#unobserve = observeDocumentOrder(
            this.#items.flatMap((item) => element(item) ?? []),
            () => {
                // order the items again, then write the first
                this.#isDirty = true;
                this.#sync();
                this.#write(this.#items[0]);
                this.#change();
            },
        );
    }

    /** Write the first item, as a value even when a function, outside a server. */
    #write(item: Item | undefined): void {
        this.#leader = item;
        if (!isServer) {
            this.#setFirst(() => item);
        }
    }

    /** Stand an item for its key, the latest mount of a key winning. */
    #stand(item: Item): void {
        // skip unkeyed builders and servers, whose signals stand still
        const key = this.#key;
        if (key === undefined || isServer) {
            return;
        }
        const name = key(item);
        const mounts = this.#mountsByKey.get(name);

        // write the item for its key
        if (mounts === undefined) {
            this.#mountsByKey.set(name, [item]);
        } else {
            mounts.push(item);
        }
        this.#keys.get(name)?.write(() => item);
    }

    /** Take an unmounted item off its key, standing the key's previous item back in. */
    #leave(item: Item): void {
        // skip unkeyed builders and servers, whose signals stand still
        const key = this.#key;
        if (key === undefined || isServer) {
            return;
        }
        const name = key(item);
        const mounts = this.#mountsByKey.get(name) ?? [];
        const rest = mounts.filter((each) => each !== item);

        // write the key's latest remaining item, or drop the key
        const latest = rest.at(-1);
        if (latest === undefined) {
            this.#mountsByKey.delete(name);
        } else {
            this.#mountsByKey.set(name, rest);
        }
        if (mounts.at(-1) !== latest) {
            this.#keys.get(name)?.write(() => latest);
        }
    }

    /** Read the signal of a key, created on the builder's owner and dropped once unread. */
    #signal(name: string): CollectionKey<Item> {
        // reuse the key's signal while read
        const found = this.#keys.get(name);
        if (found !== undefined) {
            return found;
        }

        // create the key's signal, which outlives the scope that first reads it, until none reads it
        const [read, write] = runWithOwner(this.#owner, () =>
            createSignal<Item | undefined>(undefined, {
                ownedWrite: true,
                name: "collection key",
                unobserved: () => this.#keys.delete(name),
            }),
        );
        const signal = { read, write };
        this.#keys.set(name, signal);

        return signal;
    }

    /** Lead with an item while no item leads, the settled order correcting it. */
    #lead(item: Item): void {
        if (this.#leader === undefined) {
            this.#write(item);
        }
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

/** The signal of the item standing for one key. */
interface CollectionKey<Item> {
    /** Read the item. */
    readonly read: Accessor<Item | undefined>;
    /** Replace the item, as a value even when a function. */
    readonly write: (next: () => Item | undefined) => void;
}

/** One mount of an item. */
interface CollectionMount<Item> {
    /** The item. */
    readonly item: Item;
    /** Whether the component that added it is still mounted. */
    isMounted: boolean;
    /** The reactive owner of the component that added it, null outside one. */
    readonly owner: Owner | null;
}

/** Report whether two lists of sections have the same keys, labels and items in order. */
function isSameSections<Item>(
    one: readonly CollectionSection<Item>[],
    other: readonly CollectionSection<Item>[],
): boolean {
    return (
        one.length === other.length &&
        one.every((section, index) => {
            const next = other[index];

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
