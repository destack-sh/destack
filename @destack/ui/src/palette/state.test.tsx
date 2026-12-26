import { expect, test } from "@destack/test";
import { createMemo, createSignal, flush, type QueryStatus } from "@destack/view";
import { renderHook } from "@destack/view/test";
import { AutocompleteState } from "../autocomplete/index.ts";
import { CommandState } from "../command/index.ts";
import type { PaletteUse } from "@destack/view/setting";
import {
    type PaletteGroup,
    type PaletteItem,
    PaletteState,
    type PalettePage,
    type PaletteResults,
} from "./state.ts";

/** Make an entry that records its runs. */
function entryOf(id: string, title: string, ran: string[], keywords?: readonly string[]) {
    return {
        id,
        title,
        ...(keywords === undefined ? {} : { keywords }),
        actions: [{ id: "run", title: "Run", run: () => void ran.push(id) }],
    } satisfies PaletteItem;
}

/** Make a whole group of entries by their titles. */
function groupOf(id: string, titles: () => readonly string[]): PaletteGroup {
    return {
        id,
        title: id,
        status: () => "complete",
        items: () => titles().map((title) => entryOf(title, title, [])),
    };
}

/** Open a palette over a root of tasks and a page of people, recording runs, uses and closes. */
function openPalette(uses = createSignal<readonly PaletteUse[]>([])) {
    const ran: string[] = [];
    let closes = 0;
    const people: PalettePage = {
        id: "people",
        title: "People",
        icon: "users",
        groups: [
            {
                id: "people",
                title: "People",
                status: () => "complete",
                items: () => [entryOf("ada", "Ada", ran)],
            },
        ],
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
                status: () => "complete",
                items: () => [
                    entryOf("demo", "Record the demo", ran),
                    entryOf("archive", "Archive launch", ran),
                    entryOf("pricing", "Pricing page", ran, ["archived plans"]),
                ],
            },
            { id: "commands", title: "Commands", status: () => "complete", items: () => [assign] },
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

test("list the group with the typed title first", () => {
    // find notes for a part of the text, a command by its title, and a person by a later word
    const page: PalettePage = {
        id: "root",
        title: "Launch",
        groups: [
            {
                id: "notes",
                title: "Notes",
                ranking: "owner",
                status: () => "complete",
                items: () => [entryOf("canvas", "New canvas", [])],
            },
            {
                id: "people",
                title: "People",
                status: () => "complete",
                items: () => [entryOf("person", "A new page", [])],
            },
            {
                id: "commands",
                title: "Commands",
                status: () => "complete",
                items: () => [entryOf("create", "New page", [])],
            },
        ],
    };
    const { result: palette } = renderHook(
        () =>
            new PaletteState({
                command: new CommandState(new AutocompleteState({})),
                root: () => page,
                tabs: () => [page],
                onTabChange: () => undefined,
                uses: () => [],
                onUsesChange: () => undefined,
                close: () => undefined,
            }),
    );

    // type the title's start, all of it, then a text no title opens with
    const shown = ["New pa", "New page", "page"].map((text) => {
        palette.command.search.type(text);
        flush();

        return shownIds(palette);
    });
    expect(shown).toEqual([
        [[], ["create"], ["canvas"], ["person"]],
        [[], ["create"], ["canvas"], ["person"]],
        [[], ["canvas"], ["person"], ["create"]],
    ]);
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
        groups: [{ id: "tasks", title: "Tasks", status: () => "complete", items: () => tasks }],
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

test("list the entries at hand while a group waits", () => {
    // search recent notes, above an action whose entry comes later
    const [notes, setNotes] = createSignal<readonly string[]>([]);
    const [status, setStatus] = createSignal<QueryStatus>("pending");
    const [actions, setActions] = createSignal<readonly string[]>([]);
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
                    status,
                },
                {
                    id: "actions",
                    title: "Actions",
                    status: () => "complete",
                    items: () => actions().map((action) => entryOf(action, action, [])),
                },
            ],
        };

        return new PaletteState({
            command: new CommandState(new AutocompleteState({})),
            root: () => root,
            tabs: () => [root],
            onTabChange: () => undefined,
            uses: () => [],
            onUsesChange: () => undefined,
            close: () => undefined,
        });
    });
    const read = () => ({
        isOpening: result.isOpening(),
        groups: result.results().groups.map(({ group, items }) => [group.id, items.length]),
    });

    // open without any entry
    const opening = read();

    // list the action while the notes wait
    setActions(["New note"]);
    flush();
    const waiting = read();

    // search what is there
    result.command.search.type("new");
    flush();
    const typing = read();

    // list the notes once they are found
    result.command.search.type("");
    setNotes(["Lisbon"]);
    setStatus("complete");
    flush();

    expect({ opening, waiting, typing, found: read() }).toEqual({
        opening: { isOpening: true, groups: [["recent", 0]] },
        waiting: {
            isOpening: false,
            groups: [
                ["recent", 0],
                ["actions", 1],
            ],
        },
        typing: { isOpening: false, groups: [["actions", 1]] },
        found: {
            isOpening: false,
            groups: [
                ["recent", 1],
                ["actions", 1],
            ],
        },
    });
});

test("keep an entry that opens with the text above later ones until the text changes", () => {
    // search commands, beside settings and notes that come later
    const [settings, setSettings] = createSignal<readonly string[]>([]);
    const [commands, setCommands] = createSignal(["Show keyboard", "Keyboard shortcuts"]);
    const root: PalettePage = {
        id: "root",
        title: "Launch",
        groups: [groupOf("commands", commands), groupOf("settings", settings)],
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

        return { palette, results: createMemo<PaletteResults>((last) => palette.results(last)) };
    });
    const read = () =>
        result.results().groups.map(({ group, items }) => [group.id, items.map(({ id }) => id)]);
    const type = (text: string) => {
        result.palette.command.search.type(text);
        flush();

        return read();
    };

    // find better matches in another group and in the same one
    const first = type("keyboard");
    setSettings(["Keyboard"]);
    setCommands(["Show keyboard", "Keyboard settings", "Keyboard shortcuts"]);
    flush();
    const later = read();

    // type the text anew
    type("keyboar");
    expect({ first, later, again: type("keyboard") }).toEqual({
        first: [["commands", ["Keyboard shortcuts", "Show keyboard"]]],
        later: [
            ["commands", ["Keyboard shortcuts", "Keyboard settings", "Show keyboard"]],
            ["settings", ["Keyboard"]],
        ],
        again: [
            ["settings", ["Keyboard"]],
            ["commands", ["Keyboard settings", "Keyboard shortcuts", "Show keyboard"]],
        ],
    });
});

test("keep a found note above a command and a setting that come later", () => {
    // find a note by its content, and list a command and a setting later
    const [commands, setCommands] = createSignal<readonly string[]>([]);
    const [settings, setSettings] = createSignal<readonly string[]>([]);
    const root: PalettePage = {
        id: "root",
        title: "Launch",
        groups: [
            { ...groupOf("notes", () => ["Weekly plan"]), ranking: "owner" },
            groupOf("commands", commands),
            { ...groupOf("settings", settings), ranking: "owner" },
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

        return { palette, results: createMemo<PaletteResults>((last) => palette.results(last)) };
    });
    const read = () => result.results().groups.map(({ group }) => group.id);
    result.palette.command.search.type("keyboard");
    flush();
    const first = read();
    setCommands(["Keyboard shortcuts"]);
    setSettings(["Keyboard"]);
    flush();

    expect({ first, later: read() }).toEqual({
        first: ["notes"],
        later: ["notes", "settings", "commands"],
    });
});

test("list a found note above the command that creates one", () => {
    // offer a new note at once, and find a note later
    const [notes, setNotes] = createSignal<readonly string[]>([]);
    const root: PalettePage = {
        id: "root",
        title: "Launch",
        groups: [groupOf("notes", notes), groupOf("create", () => ["New note “groceries”"])],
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

        return { palette, results: createMemo<PaletteResults>((last) => palette.results(last)) };
    });
    const read = () => result.results().groups.map(({ group }) => group.id);
    result.palette.command.search.type("groceries");
    flush();
    const first = read();
    setNotes(["Weekend groceries"]);
    flush();

    expect({ first, later: read() }).toEqual({ first: ["create"], later: ["notes", "create"] });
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
                status: () => "complete",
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
