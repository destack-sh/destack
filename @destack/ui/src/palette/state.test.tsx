import { expect, test } from "@destack/test";
import { createMemo, createSignal, flush } from "@destack/view";
import { renderHook } from "@destack/view/test";
import { AutocompleteState } from "../autocomplete/index.ts";
import { CommandState } from "../command/index.ts";
import type { PaletteUse } from "@destack/view/setting";
import { type PaletteItem, PaletteState, type PalettePage } from "./state.ts";

/** Make an entry that records its runs. */
function entryOf(id: string, title: string, ran: string[], keywords?: readonly string[]) {
    return {
        id,
        title,
        ...(keywords === undefined ? {} : { keywords }),
        actions: [{ id: "run", title: "Run", run: () => void ran.push(id) }],
    } satisfies PaletteItem;
}

/** Open a palette over a root of tasks and a page of people, recording runs, uses and closes. */
function openPalette(uses = createSignal<readonly PaletteUse[]>([])) {
    const ran: string[] = [];
    let closes = 0;
    const people: PalettePage = {
        id: "people",
        title: "People",
        icon: "users",
        groups: [{ id: "people", title: "People", items: () => [entryOf("ada", "Ada", ran)] }],
    };
    const assign: PaletteItem = {
        id: "assign",
        title: "Assign to",
        actions: [],
        page: () => people,
    };
    const root: PalettePage = {
        id: "root",
        title: "Launch",
        icon: "command",
        groups: [
            {
                id: "tasks",
                title: "Tasks",
                items: () => [
                    entryOf("demo", "Record the demo", ran),
                    entryOf("archive", "Archive launch", ran),
                    entryOf("pricing", "Pricing page", ran, ["archived plans"]),
                ],
            },
            { id: "commands", title: "Commands", items: () => [assign] },
        ],
    };
    const { result } = renderHook(() => {
        const command = new CommandState(new AutocompleteState({}));

        return new PaletteState({
            command,
            root: () => root,
            tabs: () => [root],
            onTabChange: () => undefined,
            uses: uses[0],
            onUsesChange: uses[1],
            close: () => (closes += 1),
        });
    });

    return { palette: result, ran, assign, uses, closes: () => closes };
}

/** List the ids the palette shows: recent first, then each group's. */
function shownIds(palette: PaletteState): string[][] {
    const { recent, groups } = palette.results();

    return [
        recent.map((item) => item.id),
        ...groups.map((result) => result.items.map((item) => item.id)),
    ];
}

test("rank search matches", () => {
    // search for "arc", which starts one title, starts a keyword's word, and is inside neither else
    const { palette } = openPalette();
    palette.command.search.type("arc");
    flush();

    expect(shownIds(palette)).toEqual([[], ["archive", "pricing"]]);
});

test("run and remember an entry", async () => {
    // run the demo entry, then read the root again with an empty search
    const { palette, ran, uses, closes } = openPalette();
    const demo = palette.results().groups[0]?.items[0];
    if (demo === undefined) {
        throw new TypeError("the root lists no tasks");
    }
    await palette.run(demo);
    flush();

    // a reopened palette over the same uses ranks the use first
    const reopened = openPalette(uses);
    flush();

    expect({
        ran,
        closes: closes(),
        shown: shownIds(palette),
        reopened: shownIds(reopened.palette),
    }).toEqual({
        ran: ["demo"],
        closes: 1,
        shown: [["demo"], ["archive", "pricing"], ["assign"]],
        reopened: [["demo"], ["archive", "pricing"], ["assign"]],
    });
});

test("open and leave a page", () => {
    // drill into the people page, then pop it
    const { palette, ran, assign } = openPalette();
    palette.drill(assign);
    flush();
    const onPage = [palette.page().id, shownIds(palette)];
    palette.command.pop();
    flush();

    expect({ onPage, back: palette.page().id }).toEqual({
        onPage: ["people", [[], ["ada"]]],
        back: "root",
    });
    expect(() => palette.drill(entryOf("demo", "Record the demo", ran))).toThrow(
        new TypeError("palette entry 'demo' is invalid: opens no page"),
    );
});

test("limit long groups", () => {
    // search two hundred tasks by a word the last starts with
    const ran: string[] = [];
    const tasks = Array.from({ length: 200 }, (_task, i) =>
        entryOf(`task ${String(i)}`, i === 199 ? "Pack the case" : `Case ${String(i)} pack`, ran),
    );
    const root: PalettePage = {
        id: "root",
        title: "Tasks",
        icon: "command",
        groups: [{ id: "tasks", title: "Tasks", items: () => tasks }],
    };
    const { result } = renderHook(() => {
        const command = new CommandState(new AutocompleteState({}));

        return new PaletteState({
            command,
            root: () => root,
            tabs: () => [root],
            onTabChange: () => undefined,
            uses: () => [],
            onUsesChange: () => undefined,
            close: () => undefined,
        });
    });
    const all = shownIds(result);
    result.command.search.type("pack");
    flush();
    const found = shownIds(result);

    expect([all.map((ids) => ids.length), found.map((ids) => ids.length), found[1]?.[0]]).toEqual([
        [0, 50],
        [0, 20],
        "task 199",
    ]);
});

test("reserve the rows of a pending group", () => {
    // list recent notes the owner still searches, above an action
    const [notes, setNotes] = createSignal<readonly string[]>([]);
    const [isPending, setPending] = createSignal(true);
    const { result } = renderHook(() => {
        const root: PalettePage = {
            id: "root",
            title: "Notes",
            icon: "command",
            groups: [
                {
                    id: "recent",
                    title: "Recent",
                    items: () => notes().map((note) => entryOf(note, note, [])),
                    ranking: "owner",
                    isPending,
                    limit: 3,
                },
                {
                    id: "actions",
                    title: "Actions",
                    items: () => [entryOf("new", "New note", [])],
                },
            ],
        };
        const palette = new PaletteState({
            command: new CommandState(new AutocompleteState({})),
            root: () => root,
            tabs: () => [root],
            onTabChange: () => undefined,
            uses: () => [],
            onUsesChange: () => undefined,
            close: () => undefined,
        });

        return createMemo(() =>
            palette
                .results()
                .groups.map(({ group, items, reserved }) => [group.id, items.length, reserved]),
        );
    });

    // find one note, then end the search
    const waiting = result();
    setNotes(["Lisbon"]);
    flush();
    const finding = result();
    setPending(false);
    flush();

    expect({ waiting, finding, found: result() }).toEqual({
        waiting: [
            ["recent", 0, 3],
            ["actions", 1, 0],
        ],
        finding: [
            ["recent", 1, 2],
            ["actions", 1, 0],
        ],
        found: [
            ["recent", 1, 0],
            ["actions", 1, 0],
        ],
    });
});

test("list once per change", () => {
    // count the listings while a search is typed, and after the entries change
    let listings = 0;
    const [notes, setNotes] = createSignal(["Lisbon"]);
    const root: PalettePage = {
        id: "root",
        title: "Notes",
        icon: "command",
        groups: [
            {
                id: "notes",
                title: "Notes",
                items: () => {
                    listings += 1;

                    return notes().map((note) => entryOf(note, note, []));
                },
            },
        ],
    };
    const { result } = renderHook(() => {
        const palette = new PaletteState({
            command: new CommandState(new AutocompleteState({})),
            root: () => root,
            tabs: () => [root],
            onTabChange: () => undefined,
            uses: () => [],
            onUsesChange: () => undefined,
            close: () => undefined,
        });

        return { palette, results: createMemo(() => palette.results()) };
    });
    result.results();
    for (const query of ["l", "li", "lis"]) {
        result.palette.command.search.type(query);
        flush();
        result.results();
    }
    const typed = listings;
    setNotes(["Lisbon", "Order form"]);
    flush();
    result.results();

    expect({ typed, changed: listings }).toEqual({ typed: 1, changed: 2 });
});
