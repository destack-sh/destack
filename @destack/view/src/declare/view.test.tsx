import { expect, test } from "@destack/test";
import { none } from "@destack/access";
import { ActionKeybinding, defineObject, field, nested, type ObjectType } from "@destack/object";
import { PackageVersion, PackageId } from "@destack/package";
import { account, space } from "@destack/account/object";
import { describeView } from "../inspect/index.ts";
import { Package } from "@destack/object";
import { defineView, type View } from "./view.ts";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";

/** The declaring package. */
const notes = PackageVersion.parse({
    id: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
});

/** The notes of a space a view opens. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    scope: space,
    fields: {},
    access: {
        permissions: { read: none() },
    },
});

/** The budgets of an account a view opens. */
const budget = defineObject({
    name: "budget",
    plural: "budgets",
    title: t`${plural(argument("count"), { one: "Budget", other: "Budgets" })}`,
    scope: account,
    fields: {},
    access: {
        permissions: { read: none() },
    },
});

/** The marks on a card, nested in it as attachments. */
const mark = defineObject({
    name: "mark",
    plural: "marks",
    title: t`${plural(argument("count"), { one: "Mark", other: "Marks" })}`,
    scope: space,
    fields: {},
    access: {
        permissions: { read: none() },
    },
    traits: [nested({ in: "any", add: "mark" })],
});

/** The cards of a space, which count their marks. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
    scope: space,
    fields: {
        markCount: field.rollup("count", "marks"),
    },
    attachments: [mark.attach({ by: "mark" })],
    access: {
        permissions: { read: none(), mark: none() },
    },
});

test("describe a view without loading it", () => {
    // declare a view of notes calling a package, whose component never loads
    const counter = Package.of(notes, {});
    const pinned = t`Pinned`;
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note],
            presents: [{ object: note, priority: "default" }],
            categories: ["home"],
            links: [{ path: "/?view=pinned", title: pinned }],
            audience: "person",
            packages: [counter],
            component: () => Promise.reject(new Error("loaded")),
        },
        { package: notes },
    );

    // describe the name, presented types, categories, places, packages and the client mode it renders in by default, and keep the package and opened types
    expect([view.package, view.objects, describeView(view)]).toEqual([
        notes,
        [note],
        {
            name: "notes",
            title: view.title,
            presents: [{ packageId: note.package.id, type: "note", priority: "default" }],
            opens: [{ packageId: note.package.id, type: "note" }],
            categories: ["home"],
            links: [{ path: "/?view=pinned", title: pinned }],
            audience: "person",
            packages: [notes.id],
            render: { mode: "client" },
        },
    ]);
});

test("bind keys to package actions", () => {
    // bind the note's status and title setters in a notes view
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            keys: { "note.setStatus": "s", "note.setTitle": ["t", "shift+t"] },
            component: () => Promise.reject(new Error("loaded")),
        },
        { package: notes },
    );

    expect(view.keys).toEqual({
        [`${notes.id}/note.setStatus`]: ActionKeybinding.of("s"),
        [`${notes.id}/note.setTitle`]: ActionKeybinding.of(["t", "shift+t"]),
    });
});

test("open types in their scopes", () => {
    // read the space's notes and the account's budgets
    const view = defineView(
        {
            name: "inbox",
            title: t`Inbox`,
            objects: [note, budget],
            component: () => Promise.reject(new Error("loaded")),
        },
        { package: notes },
    );

    expect([view.opens(space), view.opens(account)]).toEqual([[note], [budget]]);
});

test("refuse a view whose types count over objects it does not open", () => {
    // open cards without their marks, then with them
    const refused = thrown(() => board([card]));
    const opened = board([card, mark]).opens(space);

    expect({ refused, opened }).toEqual({
        refused:
            "view 'board' is invalid: card counts 'markCount' over 'marks', which none of its objects relates",
        opened: [card, mark],
    });
});

/** Declare a board view opening some types. */
function board(objects: readonly ObjectType[]): View {
    return defineView(
        {
            name: "board",
            title: t`Board`,
            objects,
            component: () => Promise.reject(new Error("loaded")),
        },
        { package: notes },
    );
}

/** Read the message a declaration throws, failing when it throws nothing. */
function thrown(declare: () => unknown): string {
    try {
        declare();
    } catch (error: unknown) {
        return Failure.of(error).message;
    }
    throw new TypeError("the declaration threw nothing");
}
