import { none, principal, relation } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { defineAction, defineObject, field, searchable } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionHost, ActionRegistry, flush, handle, onCleanup, palette } from "@destack/view";
import { render, stubPopovers, testWorld, wait } from "@destack/view/test";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ActionPalette, selectAll } from "./index.ts";

/** Bold the text of an editor. */
const bold = defineAction({
    name: "bold",
    title: t`Bold`,
    icon: "circle",
    category: t`Format`,
    keybinding: "mod+b",
});

/** Write a note. */
const write = defineAction({ name: "write", title: t`Write`, icon: "circle" });

/** A board with cards. */
const board = defineObject({
    name: "board",
    plural: "boards",
    title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
    access: { permissions: { read: none() } },
});

/** Cards found by their title. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: board,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string()),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [searchable({ text: ["title"] })],
    },
    (method) => ({ list: method.list(), create: method.create() }),
);

/** The person at the page. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** A board. */
const BOARD = schema.identifier("board").parse("board-01996ab0-0000-7000-8000-000000000001");

test("list actions in place first", async () => {
    // open the palette in the editor, and run its first entry
    stubPopovers();
    const ran: unknown[] = [];
    const actions = new ActionRegistry();
    const open = { id: "open", title: "Open", run: () => void ran.push("open") };
    const { container } = render(
        () => {
            onCleanup(actions.handle(selectAll, { run: () => void ran.push("select") }));
            onCleanup(actions.handle(write, { run: () => void ran.push("write") }));

            return (
                <>
                    <textarea
                        ref={handle(bold, {
                            run: ({ element }) => void ran.push(element?.tagName),
                        })}
                    />
                    <ActionPalette
                        uses={[]}
                        onUsesChange={() => undefined}
                        title="Notes"
                        groups={[
                            {
                                id: "notes",
                                title: "Notes",
                                status: () => "complete",
                                items: () => [{ id: "lisbon", title: "Lisbon", actions: [open] }],
                            },
                        ]}
                    />
                </>
            );
        },
        { actions },
    );
    flush();
    await actions.run(palette, container.querySelector("textarea"));
    flush();
    await wait(0);
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")];
    items[0]?.click();
    await wait(0);

    expect({ items: items.map((item) => item.textContent), ran }).toEqual({
        items: ["BoldFormatCtrlB", "Write", "Select allEditCtrlA", "Lisbon"],
        ran: ["TEXTAREA"],
    });
});

test("search actions once the page ends", async () => {
    // type in the search of a page that takes no more changes
    stubPopovers();
    const actions = new ActionRegistry();
    vi.spyOn(actions, "isEnded").mockReturnValue(true);
    render(
        () => {
            onCleanup(actions.handle(selectAll, { run: () => undefined }));
            onCleanup(actions.handle(write, { run: () => undefined }));

            return (
                <ActionPalette uses={[]} onUsesChange={() => undefined} title="Notes" groups={[]} />
            );
        },
        { actions },
    );
    flush();
    await actions.run(palette, null);
    await wait(0);
    flush();
    const search = present(document.querySelector<HTMLInputElement>("dialog input"), "the search");
    search.value = "wri";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await wait(0);
    flush();

    expect({
        isReadonly: search.readOnly,
        items: shownItems().map((each) => each.textContent),
    }).toEqual({
        isReadonly: false,
        items: ["Write"],
    });
});

/** List the entries the palette shows. */
function shownItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")];
}

/** List the titles of the groups the palette shows. */
function shownHeadings(): (string | null)[] {
    return [...document.querySelectorAll("[data-slot=command-group-label]")].map(
        (heading) => heading.textContent,
    );
}

test("find and open objects by search", async () => {
    // keep some cards on a device whose server never answers
    stubPopovers();
    const environment = testWorld().simulation.environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ card }), { environment });
    await DeviceReplica.migrate(storage.database, BOARD, { card });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { card },
        scope: BOARD,
        caller: PERSON,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    for (const title of ["The order book", "Margins", "Order form"]) {
        await client.card.create({ title }).predicted;
    }

    // open the palette and type
    const opened: string[] = [];
    const actions = new ActionRegistry();
    // stop following the undo with the test
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[BOARD, client]]),
            scope: BOARD,
            person: PERSON,
            installation: "installation-1",
        },
        attaching.signal,
    );
    render(
        () => (
            <ObjectNavigationContext
                value={{
                    link: () => undefined,
                    open: ({ type, scope }) => void opened.push(type, scope),
                    enter: ({ type, scope }) => void opened.push(type, scope),
                    show: () => undefined,
                }}
            >
                <ActionPalette
                    uses={[]}
                    onUsesChange={() => undefined}
                    title="Cards"
                    objects={{ types: [card] }}
                />
            </ObjectNavigationContext>
        ),
        { actions },
    );
    flush();
    await actions.run(palette, null);
    flush();
    const input = document.querySelector<HTMLInputElement>(
        "[data-slot=command-input] input, input",
    );
    if (input === null) {
        throw new TypeError("the palette has no search");
    }
    input.value = "ord";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await expect
        .poll(() => {
            flush();

            return shownItems().map((item) => item.textContent);
        })
        .toEqual(["Order form", "The order book"]);
    const marks = shownItems().map((item) => item.querySelector("mark")?.textContent);

    // type a word nothing has, found as it was meant once typing pauses
    input.value = "odrer";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await testWorld().simulation.sleep(200);
    await expect
        .poll(() => {
            flush();

            return shownHeadings();
        })
        .toEqual(["Results for “\u2068order\u2069”"]);
    const meant = shownItems().map((item) => item.querySelector("mark")?.textContent);
    shownItems()[0]?.click();
    await wait(0);

    expect({ marks, meant, opened }).toEqual({
        marks: ["Ord", "ord"],
        meant: ["Order", "order"],
        opened: ["card", BOARD],
    });
});
