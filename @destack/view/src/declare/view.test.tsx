import { expect, refusal, test } from "@destack/test";
import { none } from "@destack/access";
import {
    Keybinding,
    defineAction,
    defineObject,
    field,
    nested,
    type ObjectType,
} from "@destack/object";
import { PackageVersion, PackageId } from "@destack/package";
import { account, space } from "@destack/account/object";
import { describeView } from "../inspect/index.ts";
import { Package } from "@destack/object";
import {
    definePhaseRoute,
    defineRoute,
    defineRoutes,
    defineView,
    type RouteDefinition,
    type RouteParameters,
    type View,
    ViewQuery,
} from "./view.ts";
import { Failure } from "@destack/error";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { Identifier, schema } from "@destack/schema";

/** Load an empty page. */
const component = async () => ({ default: () => <p /> });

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
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    scope: space,
    fields: {},
    access: {
        permissions: { read: none() },
    },
});

/** The pages of a space, addressed by their slug. */
const page = defineObject({
    name: "page",
    plural: "pages",
    title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
    scope: space,
    key: "slug",
    fields: { slug: field.string() },
    access: {
        permissions: { read: none() },
    },
});

/** The budgets of an account a view opens. */
const budget = defineObject({
    name: "budget",
    plural: "budgets",
    title: t`${plural(argument("count"), { one: "budget", other: "budgets" })}`,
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
    title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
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
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    fields: {
        markCount: field.rollup("count", "marks"),
    },
    attachments: [mark.attach({ by: "mark" })],
    access: {
        permissions: { read: none(), mark: none() },
    },
});

/** Load a component that never loads, as a description reads none. */
const unloaded = (): Promise<never> => Promise.reject(new Error("loaded"));

test("describe a view without loading it", () => {
    // declare a view of notes calling a package, whose component never loads
    const counter = Package.of(notes, {});
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note],
            routes: [
                defineRoute("/", {
                    title: t`Notes`,
                    component: unloaded,
                }),
                defineRoute("/:note", {
                    parameters: { note },
                    component: unloaded,
                }),
            ],
            panels: [
                {
                    name: "outline",
                    title: t`Outline`,
                    region: "end",
                    component: unloaded,
                },
            ],
            categories: ["home"],
            audience: "person",
            packages: [counter],
            component: unloaded,
        },
        { package: notes },
    );

    // describe the name, routes, panels, actions, categories, packages and the client mode it renders in by default, and keep the package and opened types
    expect([view.package, view.objects, describeView(view)]).toEqual([
        notes,
        [note],
        {
            name: "notes",
            title: view.title,
            routes: [
                {
                    path: "/",
                    search: "view",
                    objects: {},
                    priority: "default",
                    collection: null,
                    title: t`Notes`,
                },
                {
                    path: "/:note",
                    search: "view",
                    objects: { note: { packageId: note.package.id, type: "note" } },
                    priority: "default",
                    collection: null,
                    title: null,
                },
            ],
            panels: [{ name: "outline", title: t`Outline`, region: "end" }],
            actions: [],
            opens: [{ packageId: note.package.id, type: "note" }],
            categories: ["home"],
            audience: "person",
            packages: [notes.id],
            keys: {},
            render: { mode: "client" },
        },
    ]);
});

test("refuse two panels of one name", async () => {
    // declare a view with two outlines
    const outline = {
        name: "outline",
        title: t`Outline`,
        region: "end",
        component: unloaded,
    } as const;
    const declared = () =>
        defineView({
            name: "notes",
            title: t`Notes`,
            panels: [outline, { ...outline, region: "start" }],
            component: unloaded,
        });

    expect(await refusal(declared)).toEqual([
        "BAD_REQUEST",
        "PANEL_INVALID",
        "panel 'outline' is invalid: view 'notes' declares it twice",
    ]);
});

test("read and write the state every view keeps in its query", () => {
    // read the list's layout, leaving the query's other keys, and leave out what is absent on writing
    expect([ViewQuery.read({ layout: "board", sort: "title" }), ViewQuery.read({})]).toEqual([
        { layout: "board" },
        {},
    ]);
    expect([ViewQuery.write({ layout: "board" }), ViewQuery.write({})]).toEqual([
        { layout: "board" },
        {},
    ]);
});

test("refuse own state under a key every view keeps", async () => {
    // declare a view whose own state takes the list's layout
    const refused = await refusal(() =>
        defineView({
            name: "notes",
            title: t`Notes`,
            state: schema.object({ layout: schema.string() }),
            component: unloaded,
        }),
    );

    expect(refused).toEqual([
        "BAD_REQUEST",
        "VIEW_INVALID",
        "view 'notes' is invalid: declares state 'layout', which every view keeps",
    ]);
});

test("title a route by itself, its layout or its type", () => {
    // read the headings of two lists of notes and of an archive in English
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const listing = defineRoute("/notes", {
        collection: note,
        component: async () => ({ default: () => null }),
    });
    const { list } = defineRoutes(note, {
        title: t`Diary`,
        list: async () => ({ default: () => null }),
    });
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({ default: () => null }),
    });

    expect([listing, list, archive].map((route) => route.title(localization, {}))).toEqual([
        "Notes",
        "Diary",
        "Archive",
    ]);

    // title the list without a title of its own by the layout it shows
    expect([listing, list].map((route) => route.title(localization, {}, t`Board`))).toEqual([
        "Board",
        "Diary",
    ]);
});

test("title the phase route by the phase its address picks", () => {
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const phases = definePhaseRoute(async () => ({ default: () => null }));

    expect([
        phases.title(localization, { phase: "trashed" }),
        phases.title(localization, { phase: "archived" }),
        phases.title(localization, { phase: "template" }),
    ]).toEqual(["Trash", "Archive", "Templates"]);
});

test("refuse a route with no object, list or title", async () => {
    // declare a route without a title through parameters too wide for the type to require one
    const definition: RouteDefinition<"/archive", RouteParameters> = {
        component: async () => ({ default: () => null }),
    };
    const refused = await refusal(() => defineRoute("/archive", definition));

    expect(refused).toEqual([
        "BAD_REQUEST",
        "ROUTE_INVALID",
        "route '/archive' is invalid: shows no object and lists no type, so it needs a title",
    ]);
});

test("match fixed paths before objects at the root", () => {
    // declare notes at the root, before the pages and the phases
    const noteRoutes = defineRoutes(note, { path: "/", list: component, object: component });
    const pageRoutes = defineRoutes(page, { list: component, object: component });
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note, page],
            routes: [
                ...Object.values(noteRoutes),
                ...Object.values(pageRoutes),
                definePhaseRoute(component),
            ],
            component,
        },
        { package: notes },
    );

    // match a note only where no fixed path does
    const shown = (path: string) => view.routes.find((route) => route.match(path) !== null)?.path;
    expect({
        start: view.start()?.path,
        paths: ["/", "/budget-1", "/pages", "/pages/groceries", "/phases"].map(shown),
    }).toEqual({
        start: "/",
        paths: ["/", "/:note", "/pages", "/pages/:page", "/phases"],
    });
});

test("refuse a path that reads as an object at the root", () => {
    // declare pages at the root, whose keys take any word
    const routes = Object.values(defineRoutes(page, { path: "/", object: component }));
    const definition = { name: "pages", title: t`Pages`, objects: [page], component };
    const declare = () =>
        defineView(
            { ...definition, routes: [...routes, definePhaseRoute(component)] },
            { package: notes },
        );

    expect(declare).toThrow(
        "view 'pages' is invalid: path '/phases' also reads as an object of type 'page'",
    );
});

test("write route arguments as path texts and references", () => {
    // declare a route of a page, a note and a filter
    const route = defineRoute("/:page/:note/:filter", {
        parameters: { page, note, filter: schema.object({ tag: schema.string() }) },
        component: async () => ({ default: () => <p /> }),
    });
    const scope = "space-019f7480-0000-7000-8000-000000000002";
    const row = { scope, id: "page-019f7480-0000-7000-8000-000000000003", slug: "groceries" };
    const shown = note.reference(scope, "note-019f7480-0000-7000-8000-000000000004");
    const values = { page: row, note: shown, filter: { tag: "home" } };

    // write a keyed row by its key, a reference by its identifier, and other values as JSON
    expect(route.texts(values)).toEqual({
        page: "groceries",
        note: Identifier.compact(schema.identifier("note").parse(shown.id)),
        filter: '{"tag":"home"}',
    });
    expect(route.objects(values)).toEqual({ page: page.reference(scope, row.id), note: shown });
});

test("match path texts their parameters read", () => {
    // declare a route of a lowercase name and a JSON filter
    const route = defineRoute("/:name/:filter", {
        title: t.context("title")`Filter`,
        parameters: {
            name: schema.string().regex(/^[a-z]+$/u),
            filter: schema.object({ tag: schema.string() }),
        },
        component: async () => ({ default: () => <p /> }),
    });

    // match valid paths and refuse the rest
    expect([
        route.match('/notes/{"tag":"home"}'),
        route.match('/.destack/{"tag":"home"}'),
        route.match("/notes/health"),
        route.match("/notes"),
    ]).toEqual([{ name: "notes", filter: '{"tag":"home"}' }, null, null, null]);
});

test("bind keys to actions", () => {
    // bind s to pinning a note, and t and shift+t to opening one
    const pin = defineAction(
        { name: "note.pin", title: t`Pin`, icon: "circle" },
        { package: notes },
    );
    const open = defineAction(
        { name: "note.open", title: t`Open`, icon: "circle" },
        { package: notes },
    );
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note],
            keybindings: [
                { key: "s", action: pin },
                { key: "t", action: open },
                { key: "shift+t", action: open },
            ],
            component: unloaded,
        },
        { package: notes },
    );

    // expect each action's keys, and both offered once
    expect({
        keys: view.keys,
        offered: view.offered().map((action) => action.name),
    }).toEqual({
        keys: {
            [`${notes.id}/note.pin`]: Keybinding.of(pin.reference, pin.focus, "s"),
            [`${notes.id}/note.open`]: Keybinding.of(open.reference, open.focus, ["t", "shift+t"]),
        },
        offered: ["note.pin", "note.open"],
    });
});

test("offer the creations of the types routes list", () => {
    // list tasks, and open comments without a list
    const define = (name: string) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
                scope: space,
                fields: { title: field.string() },
            },
            (method) => ({ create: method.create({ title: t`New item` }) }),
            { package: notes },
        );
    const task = define("task");
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [task, define("comment")],
            routes: [defineRoute("/tasks", { collection: task, component: unloaded })],
            component: unloaded,
        },
        { package: notes },
    );

    expect(view.actions.map((action) => action.name)).toEqual(["task.create"]);
});

test("open types in their scopes", () => {
    // read the space's notes and the account's budgets
    const view = defineView(
        {
            name: "inbox",
            title: t`Inbox`,
            objects: [note, budget],
            component: unloaded,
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
            component: unloaded,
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

test("find the route showing an object of a type", () => {
    // declare a view with a start, a route of a page, and one of a note
    const pageRoute = defineRoute("/page/:page", {
        parameters: { page },
        component: async () => ({ default: () => <p /> }),
    });
    const noteRoute = defineRoute("/:note", {
        parameters: { note },
        component: async () => ({ default: () => <p /> }),
    });
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note, page],
            routes: [
                defineRoute("/", {
                    title: t`Notes`,
                    component: async () => ({ default: () => <p /> }),
                }),
                pageRoute,
                noteRoute,
            ],
            component: async () => ({ default: () => <p /> }),
        },
        { package: notes },
    );
    const scope = "space-019f7480-0000-7000-8000-000000000002";
    const shown = note.reference(scope, "note-019f7480-0000-7000-8000-000000000004");
    const other = { ...shown, type: "budget" };

    // show a note on its route, a keyed page by its identifier, and nothing else
    expect([
        view.destination(shown),
        view.destination(page.reference(scope, "page-019f7480-0000-7000-8000-000000000003")),
        view.destination(other),
    ]).toEqual([
        { route: noteRoute, parameters: { note: { scope, id: shown.id } } },
        {
            route: pageRoute,
            parameters: { page: { scope, id: "page-019f7480-0000-7000-8000-000000000003" } },
        },
        undefined,
    ]);
});

test("skip the space in isOpening for public views without space objects", () => {
    // declare a public view without objects, a public view with a space object, and a signed-in view
    const publicPlain = defineView(
        {
            name: "sign-in",
            title: t`Sign in`,
            audience: "anyone",
            component: async () => ({ default: () => <p /> }),
        },
        { package: notes },
    );
    const publicWithObjects = defineView(
        {
            name: "public-notes",
            title: t`Public notes`,
            audience: "anyone",
            objects: [note],
            component: async () => ({ default: () => <p /> }),
        },
        { package: notes },
    );
    const signedIn = defineView(
        {
            name: "command",
            title: t`Command`,
            component: async () => ({ default: () => <p /> }),
        },
        { package: notes },
    );

    // open the space for signed-in views and public views with space objects alone
    expect([
        publicPlain.isOpening("space"),
        publicWithObjects.isOpening("space"),
        signedIn.isOpening("space"),
    ]).toEqual([false, true, true]);
});
