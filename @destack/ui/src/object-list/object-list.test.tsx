import { principal } from "@destack/access";
import { Search } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Layout, nested, orderable, searchable } from "@destack/object";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    ActionHost,
    ActionRegistry,
    flush,
    type JSX,
    onCleanup,
    omit,
    useActions,
} from "@destack/view";
import { render } from "@destack/view/test";
import { SearchContext } from "../highlight/index.ts";
import { layOutElements, layOutItems } from "../virtualizer/test/layout.ts";
import {
    ObjectList,
    ObjectListGroupHeader,
    ObjectListGroupTitle,
    ObjectListItem,
    ObjectListItemExcerpt,
    ObjectListItemTitle,
    ObjectListRows,
    ObjectListState,
    ObjectListViewport,
} from "./index.ts";

/** The scope the notes live in. */
const SCOPE = "notebook-1";

/** The height of a row and of a heading in the test's layout. */
const ROW = 32;

/** A notebook with notes. */
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
});

/** A note in a stage, ordered among all notes and nested under another one. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    scope: notebook,
    fields: {
        /** What the note says. */
        title: field.string(schema.string()).labeled(t.context("label")`title`),
        /** How far the note is. */
        stage: field.enum(["draft", "done"]).labeled(t.context("label")`stage`),
    },
    traits: [
        orderable({ within: [] }),
        nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
    ],
});

/** Write a note's row. */
const row = (id: string, stage: "draft" | "done", parent: string | null = null) => ({
    id,
    scope: SCOPE,
    title: id,
    stage,
    parent: parent === null ? null : note.reference(SCOPE, parent),
});

/** A post with a quote under it and another one in the next stage, between two others. */
const NOTES = [
    row("post", "draft"),
    row("quote", "draft", "post"),
    row("brief", "done"),
    row("reply", "done", "post"),
    row("video", "done"),
];

/** Attach the actions of a person on a page until the test ends. */
function attachActions(): ActionRegistry {
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: SCOPE,
            person: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
            installation: "installation-1",
        },
        attaching.signal,
    );

    return actions;
}

/** List the notes by stage, and record what each move writes. */
function drawNotes(children: "tree" | "flat") {
    // draw every row in view
    layOutElements({ client: 400, scroll: 400 });
    layOutItems(() => ROW);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 400, 400),
    );
    onTestFinished(() => void vi.restoreAllMocks());
    const layout = Layout.of({
        name: "stages",
        title: t.context("title")`Notes by stage`,
        groupBy: ["stage"],
        hasEmptyGroups: true,
        ...(children === "tree" ? { children } : {}),
        display: { kind: "list" },
    });
    const moves: JsonObject[] = [];
    const Notes = (): JSX.Element => {
        // record the written values, with the objects by their identifiers
        onCleanup(
            useActions().handle(note.action("move"), {
                run: ({ values }) => {
                    const ids = schema.array(ObjectReference).parse(values["id"]);
                    const parent = ObjectReference.nullable().safeParse(values["parent"]).data;
                    moves.push({
                        ...values,
                        id: ids.map(({ id }) => id),
                        ...(parent === undefined ? {} : { parent: parent?.id ?? null }),
                    });
                },
            }),
        );
        const list = new ObjectListState({
            object: note,
            layout: () => layout,
            groups: () => note.groups(layout, NOTES, [["draft", "done"]], {}),
            onLayoutChange: () => {},
        });

        return (
            <ObjectList state={list}>
                <ObjectListViewport>
                    <ObjectListRows
                        state={list}
                        heading={(section) => (
                            <ObjectListGroupHeader state={list} {...section}>
                                <ObjectListGroupTitle />
                            </ObjectListGroupHeader>
                        )}
                    >
                        {(cell) => (
                            <ObjectListItem {...omit(cell, "item", "depth", "onPick")}>
                                <ObjectListItemTitle>{cell.item.title}</ObjectListItemTitle>
                            </ObjectListItem>
                        )}
                    </ObjectListRows>
                </ObjectListViewport>
            </ObjectList>
        );
    };

    // render the list where the person's actions run
    const actions = attachActions();
    const { container } = render(() => <Notes />, { actions });
    flush();

    // press keys on a note
    const press = (id: string, key: string, options: KeyboardEventInit = {}) => {
        const cell = container.querySelector<HTMLElement>(`[data-item="${id}"]`);
        cell?.focus();
        cell?.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
        );
        flush();
    };

    // drag a note down or up by its cell, to an offset from the list's top
    const drag = (id: string, from: number, to: number) => {
        const cell = container.querySelector<HTMLElement>(`[data-item="${id}"]`);
        const dataTransfer = new DataTransfer();
        for (const [type, y] of [
            ["dragstart", from],
            ["dragover", to],
            ["drop", to],
            ["dragend", to],
        ] as const) {
            // place the event, as the document's own drag events have no position
            const event = new MouseEvent(type, {
                clientX: 10,
                clientY: y,
                bubbles: true,
                cancelable: true,
            });
            cell?.dispatchEvent(Object.assign(event, { dataTransfer }));
            flush();
        }
    };

    return { moves, press, drag };
}

test("move notes under their parents", async () => {
    // step the reply past the notes around it, and the quote into the next stage
    const { moves, press } = drawNotes("tree");
    const keys = { ctrlKey: true, shiftKey: true };
    const steps = [
        ["reply", "ArrowUp"],
        ["reply", "ArrowDown"],
        ["quote", "ArrowDown"],
        // move the quote out of the post, and put the reply under the brief
        ["quote", "ArrowLeft"],
        ["reply", "ArrowRight"],
    ] as const;
    for (const [index, [id, key]] of steps.entries()) {
        press(id, key, keys);
        await vi.waitFor(() => expect(moves.length).toBe(index + 1));
    }

    expect(moves).toEqual([
        { id: ["reply"], stage: "done", after: null },
        { id: ["reply"], stage: "done", after: "video" },
        { id: ["quote"], stage: "done", after: null },
        { id: ["quote"], stage: "draft", after: "post", parent: null },
        { id: ["reply"], stage: "done", after: null, parent: "brief" },
    ]);
});

test("move selected notes under their parents", async () => {
    // select the reply and the note after it, then step them past the brief
    const { moves, press } = drawNotes("flat");
    press("reply", "x");
    press("reply", "ArrowDown", { shiftKey: true });
    press("reply", "ArrowUp", { ctrlKey: true, shiftKey: true });

    await vi.waitFor(() => expect(moves.length).toBe(1));
    expect(moves).toEqual([{ id: ["reply", "video"], stage: "done", after: null }]);
});

test("drag notes to another stage", async () => {
    // drag the reply below the quote, and the quote onto the heading after it
    const { moves, drag } = drawNotes("tree");
    drag("reply", ROW * 5.5, ROW * 2.75);
    await vi.waitFor(() => expect(moves.length).toBe(1));
    drag("quote", ROW * 2.5, ROW * 3.75);
    await vi.waitFor(() => expect(moves.length).toBe(2));

    expect(moves).toEqual([
        { id: ["reply"], stage: "draft", after: "post" },
        { id: ["quote"], stage: "done", after: null },
    ]);
});

test("show the passage a search matches", () => {
    // list letters found by their title, by their text and by neither
    layOutElements({ client: 400, scroll: 400 });
    layOutItems(() => ROW);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 400, 400),
    );
    onTestFinished(() => void vi.restoreAllMocks());
    const letter = defineObject({
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: notebook,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            body: field.text().labeled(t.context("label")`body`),
        },
        traits: [searchable({ text: ["title", "body"] })],
    });
    const layout = Layout.of({
        name: "all",
        title: t.context("title")`Letters`,
        groupBy: ["title"],
        display: { kind: "list" },
    });
    const rows = [
        ["title", "Press list", "Send the press kit"],
        ["text", "Launch", "Send the press kit"],
        ["neither", "Harbour", "Book the boat"],
    ].map(([id = "", title, body]) => ({ id, scope: SCOPE, title, body: [{ text: body }] }));
    const Letters = (): JSX.Element => {
        const list = new ObjectListState({
            object: letter,
            layout: () => layout,
            groups: () => letter.groups(layout, rows, [], {}),
            onLayoutChange: () => {},
        });

        return (
            <SearchContext value={() => Search.of("press")}>
                <ObjectList state={list}>
                    <ObjectListViewport>
                        <ObjectListRows state={list} heading={() => null}>
                            {(cell) => (
                                <ObjectListItem {...omit(cell, "item", "depth", "onPick")}>
                                    <ObjectListItemExcerpt>Subtitle</ObjectListItemExcerpt>
                                </ObjectListItem>
                            )}
                        </ObjectListRows>
                    </ObjectListViewport>
                </ObjectList>
            </SearchContext>
        );
    };
    const { container } = render(() => <Letters />, { actions: attachActions() });
    flush();

    // expect the passage only where the title does not match
    const shown = Array.from(container.querySelectorAll("[data-item]"), (cell) => [
        cell.getAttribute("data-item"),
        cell.textContent,
        cell.querySelector("mark")?.textContent,
    ]);
    expect(shown).toEqual([
        ["neither", "Subtitle", undefined],
        ["text", "Send the press kit", "press"],
        ["title", "Subtitle", undefined],
    ]);
});
