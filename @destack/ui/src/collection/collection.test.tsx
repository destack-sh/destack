import { expect, onTestFinished, test } from "@destack/test";
import {
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    flush,
    type JSX,
    Loading,
    Show,
    untrack,
} from "@destack/view";
import { render, wait } from "@destack/view/test";
import { Collection, CollectionBuilder, type CollectionSection } from "./collection.ts";

/** A note of a test collection. */
interface Note {
    /** The note's id. */
    readonly id: string;
    /** The note's title. */
    readonly title: string;
    /** Whether the note is archived and unavailable. */
    readonly isArchived?: boolean;
}

/** The sections of a test collection: two pinned notes and two recent ones, one archived. */
const SECTIONS: readonly CollectionSection<Note>[] = [
    {
        key: "pinned",
        label: "Pinned",
        items: [
            { id: "groceries", title: "Groceries" },
            { id: "lisbon", title: "Trip to Lisbon" },
        ],
    },
    {
        key: "recent",
        items: [
            { id: "plans", title: "Plans" },
            { id: "taxes", title: "Taxes", isArchived: true },
        ],
    },
];

/** Run a function inside a reactive root disposed after the test. */
function rooted<Value>(run: () => Value): Value {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return run();
    });
}

/** Create a collection of notes from sections, disposed after the test. */
function createNotes(sections: () => readonly CollectionSection<Note>[]): Collection<Note> {
    return rooted(
        () =>
            new Collection<Note>({
                sections,
                key: (note) => note.id,
                text: (note) => note.title,
                isDisabled: (note) => note.isArchived === true,
            }),
    );
}

test("number section items", () => {
    const notes = createNotes(() => SECTIONS);

    expect({
        keys: notes.keys(),
        size: notes.size(),
        places: [notes.index("groceries"), notes.index("taxes"), notes.index("missing")],
        at: [notes.at(2), notes.at(4)],
        item: notes.item("lisbon"),
        texts: [notes.text("plans"), notes.text("missing")],
        has: [notes.has("plans"), notes.has("missing")],
        disabled: [notes.isDisabled("plans"), notes.isDisabled("taxes"), notes.isDisabled("x")],
    }).toEqual({
        keys: ["groceries", "lisbon", "plans", "taxes"],
        size: 4,
        places: [0, 3, undefined],
        at: ["plans", undefined],
        item: { id: "lisbon", title: "Trip to Lisbon" },
        texts: ["Plans", ""],
        has: [true, false],
        disabled: [false, true, true],
    });
});

test("rerun only changed readers", () => {
    // follow how often two keys' readers run while the shown notes change
    const [search, setSearch] = createSignal("");
    const runs = { plans: 0, groceries: 0 };
    const notes = createNotes(() =>
        SECTIONS.map((section) => ({
            ...section,
            items: section.items.filter((note) => note.title.toLowerCase().includes(search())),
        })),
    );
    rooted(() => {
        createEffect(
            () => notes.has("plans"),
            () => {
                runs.plans += 1;
            },
        );
        createEffect(
            () => notes.has("groceries"),
            () => {
                runs.groceries += 1;
            },
        );
    });
    flush();
    setSearch("gro");
    flush();
    setSearch("groc");
    flush();

    // plans leaves once and groceries never does
    expect({ keys: notes.keys(), runs }).toEqual({
        keys: ["groceries"],
        runs: { plans: 2, groceries: 1 },
    });
});

test("lay out sections that load", async () => {
    // read a collection whose sections wait for a load, then show them once loaded
    const load = Promise.withResolvers<readonly CollectionSection<Note>[]>();
    const [loading, setLoad] = createSignal(load);
    const { container } = render(() => {
        const sections = createMemo(() => loading().promise);
        const notes = new Collection<Note>({
            sections,
            key: (note) => note.id,
            text: (note) => note.title,
        });

        return (
            <Loading fallback={null}>
                <p>{notes.keys().join(",")}</p>
            </Loading>
        );
    });
    load.resolve(SECTIONS);
    await wait(0);
    flush();
    const first = container.textContent;

    // load other sections while the first stay shown
    const next = Promise.withResolvers<readonly CollectionSection<Note>[]>();
    setLoad(next);
    flush();
    const held = container.textContent;
    next.resolve(SECTIONS.slice(1));
    await wait(0);
    flush();

    expect([first, held, container.textContent]).toEqual([
        "groceries,lisbon,plans,taxes",
        "groceries,lisbon,plans,taxes",
        "plans,taxes",
    ]);
});

test("list items in mount order", () => {
    // add three items, the second inside a root that disposes
    const builder = rooted(() => new CollectionBuilder<string>());
    const disposeSecond = rooted(() =>
        createRoot((dispose) => {
            builder.add("second");

            return dispose;
        }),
    );
    rooted(() => {
        builder.add("first");
        builder.add("third");
    });
    flush();
    const mounted = builder.items();
    disposeSecond();
    flush();

    expect({ mounted, listed: builder.items() }).toEqual({
        mounted: ["second", "first", "third"],
        listed: ["first", "third"],
    });
});

test("remount equal items", () => {
    // mount the same name twice, unmount one, then unmount the other and mount it again unread
    const builder = rooted(() => new CollectionBuilder<string>());
    const mount = () =>
        rooted(() =>
            createRoot((dispose) => {
                builder.add("Ada");

                return dispose;
            }),
        );
    const [first, second] = [mount(), mount()];
    flush();
    const both = builder.items();
    first();
    flush();
    const one = builder.items();
    second();
    mount();
    flush();

    expect([both, one, builder.items()]).toEqual([["Ada", "Ada"], ["Ada"], ["Ada"]]);
});

test("skip items waiting to load", async () => {
    // show a child and start a load in one change, and rerun a reader while the load runs
    const load = Promise.withResolvers<string>();
    const [isShown, setShown] = createSignal(false);
    const [ticks, setTicks] = createSignal(0);
    const { container } = render(() => {
        const builder = new CollectionBuilder<string>();
        const data = createMemo(() => (isShown() ? load.promise : "none"));
        const Child = () => {
            builder.add("child");

            return <i />;
        };

        return (
            <p>
                {ticks()}:{builder.size()}:{data()}
                <Show when={isShown()}>
                    <Child />
                </Show>
            </p>
        );
    });
    setShown(true);
    flush();
    setTicks(1);
    flush();
    const held = container.textContent;
    load.resolve("loaded");
    await wait(0);
    flush();

    expect([held, container.textContent]).toEqual(["1:0:none", "1:1:loaded"]);
});

test("replace an item on remount", () => {
    // add a card in one column, remount it in another before the first unmounts, then unmount the first
    const builder = rooted(
        () =>
            new CollectionBuilder<{ readonly key: string; readonly column: string }>(
                undefined,
                (card) => card.key,
            ),
    );
    const disposeTodo = rooted(() =>
        createRoot((dispose) => {
            builder.add({ key: "post", column: "todo" });

            return dispose;
        }),
    );
    rooted(() => builder.add({ key: "post", column: "doing" }));
    flush();
    const during = builder.items();
    disposeTodo();
    flush();

    expect({ during, after: builder.items() }).toEqual({
        during: [{ key: "post", column: "doing" }],
        after: [{ key: "post", column: "doing" }],
    });
});

test("read the earlier item again", () => {
    // remount a card, then unmount the newer mount while the earlier one stays
    const builder = rooted(
        () => new CollectionBuilder<{ readonly column: string }>(undefined, () => "post"),
    );
    rooted(() => builder.add({ column: "todo" }));
    const disposeDoing = rooted(() =>
        createRoot((dispose) => {
            builder.add({ column: "doing" });

            return dispose;
        }),
    );
    flush();
    const during = [builder.items(), builder.item("post")];
    disposeDoing();
    flush();

    expect([during, [builder.items(), builder.item("post")]]).toEqual([
        [[{ column: "doing" }], { column: "doing" }],
        [[{ column: "todo" }], { column: "todo" }],
    ]);
});

test("order items by document place", async () => {
    // add three items whose elements stand in the document in another order than they mounted
    const list = document.createElement("ul");
    document.body.append(list);
    onTestFinished(() => list.remove());
    const elements = new Map(
        ["first", "second", "third"].map((name) => [name, document.createElement("li")] as const),
    );
    list.append(...["third", "first", "second"].map((name) => elements.get(name) ?? list));
    const builder = rooted(() => {
        const ordered = new CollectionBuilder<string>((name) => elements.get(name));
        for (const name of ["first", "second", "third"]) {
            ordered.add(name);
        }

        return ordered;
    });
    await Promise.resolve();
    flush();

    expect(builder.items()).toEqual(["third", "first", "second"]);
});

test("keep interleaved mounts visible immediately without repeated document-order sorts", async () => {
    // mount fifty items with DOM elements while checking size and key lookups after each mount
    const list = document.createElement("ul");
    document.body.append(list);
    onTestFinished(() => list.remove());
    let elementReads = 0;
    const elements = new Map<string, HTMLLIElement>();
    const sizes: number[] = [];
    const builder = rooted(() => {
        const built = new CollectionBuilder<string>(
            (name) => {
                elementReads += 1;

                return elements.get(name);
            },
            (name) => name,
        );
        for (let index = 0; index < 50; index += 1) {
            const name = `item-${String(index)}`;
            const itemElement = document.createElement("li");
            list.append(itemElement);
            elements.set(name, itemElement);
            built.add(name);
            sizes.push(built.size());
            expect(built.item(name)).toBe(name);
        }

        return built;
    });
    const readsBeforeFlush = elementReads;
    await Promise.resolve();
    flush();

    // every same-flush read saw its mount immediately, and element reads stay O(n) rather than O(n^2)
    expect([sizes[0], sizes[49], builder.size()]).toEqual([1, 50, 50]);
    expect(readsBeforeFlush).toBeLessThanOrEqual(150);
});

test("keep updating when a mounted item's owner disposes inside the same flush", async () => {
    // mount one item in a child root and dispose it before the flush settles, then mount another
    const list = document.createElement("ul");
    document.body.append(list);
    onTestFinished(() => list.remove());
    const elements = new Map<string, HTMLLIElement>();
    const builder = rooted(() => new CollectionBuilder<string>((name) => elements.get(name)));

    const disposeFirst = createRoot((dispose) => {
        const firstElement = document.createElement("li");
        list.append(firstElement);
        elements.set("first", firstElement);
        builder.add("first");

        return dispose;
    });
    disposeFirst();
    flush();
    await Promise.resolve();

    rooted(() => {
        const secondElement = document.createElement("li");
        list.append(secondElement);
        elements.set("second", secondElement);
        builder.add("second");
    });
    flush();
    await Promise.resolve();

    expect(builder.items()).toEqual(["second"]);
});

/** A list item of a test collection. */
interface Entry {
    /** The name. */
    readonly name: string;
    /** Read the element, none before it mounts. */
    readonly element: () => HTMLElement | undefined;
}

/** Render a list item that joins a collection. */
function EntryItem(properties: {
    /** The collection. */
    readonly entries: CollectionBuilder<Entry>;
    /** The name. */
    readonly name: string;
}): JSX.Element {
    let element: HTMLElement | undefined;
    const { entries, name } = untrack(() => ({ ...properties }));
    entries.add({ name, element: () => element });

    return <li ref={(created) => (element = created)}>{name}</li>;
}

test("order items of a loading boundary", async () => {
    // mount the last item before the first
    const loaded = Promise.withResolvers<string>();
    const noted = Promise.withResolvers<string>();
    const entries = rooted(() => new CollectionBuilder<Entry>((entry) => entry.element()));
    function List(): JSX.Element {
        const name = createMemo(() => loaded.promise);
        const note = createMemo(() => noted.promise);
        const last = <EntryItem entries={entries} name="last" />;

        return (
            <ol>
                <Show when={name()}>
                    {(first) => <EntryItem entries={entries} name={first()} />}
                </Show>
                {last}
                <li>{note()}</li>
            </ol>
        );
    }
    const { container } = render(() => (
        <Loading fallback={null}>
            <List />
        </Loading>
    ));
    const orders = [entries.items().map((entry) => entry.name)];

    // mount the first, then show both
    loaded.resolve("first");
    await wait(0);
    noted.resolve("note");
    await wait(0);
    orders.push(entries.items().map((entry) => entry.name));

    expect({ text: container.textContent, orders }).toEqual({
        text: "firstlastnote",
        orders: [["last"], ["first", "last"]],
    });
});
