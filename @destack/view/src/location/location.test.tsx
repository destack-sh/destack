import { destackTheme } from "@destack/theme/declare";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Digest, Identifier, schema } from "@destack/schema";
import { ViewDescription } from "@destack/package/manifest";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { defineRoute, defineView, type View, type ViewQueryChange } from "../declare/view.ts";
import { ActionRegistry, useActions } from "../page/action.ts";
import { ViewHost, ViewMount, ViewMountContext } from "../page/context.ts";
import { SCENARIO_PARAMETERS, ViewContext } from "../declare/context.ts";
import { ScenarioAddress, VIEW_PARAMETER } from "../scenario/page/address.ts";
import { TIME_PARAMETER } from "../scenario/page/page.ts";
import { renderView } from "../page/mount.ts";
import { testBrowser } from "../test/browser.ts";
import { framedMount } from "../test/frame.ts";
import { frameShell } from "../test/shell.ts";
import { createEffect, createMemo, flush, onCleanup, untrack } from "../solid/reactive.ts";
import { Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { LocationList, LocationState, useLocation } from "./location.ts";
import { useLink } from "./link.tsx";
import { Outlet } from "./outlet.tsx";
import { PanelOutlet } from "./panel.tsx";
import type { JSX } from "@solidjs/web";
import { defineObject, field, ObjectInput } from "@destack/object";
import { space } from "@destack/account/object";
import { none } from "@destack/access";
import { IconSpriteDocument } from "../page/sprite.ts";
import { ShellContext } from "../frame/shell.tsx";
import { ViewContent } from "../page/mount.ts";

/** The visitor the pages render for. */
const VISITOR = principal.anonymous.reference(Scope.universe.id, "anonymous");

/** Refuse a call the pages never make. */
function refuse(): never {
    throw new Error("the page makes no calls");
}

/** Read the path a view's page shows at an address of its origin, and the address of its board. */
function shown(view: View, board: ReturnType<typeof defineRoute>, path: string): string {
    // render the view's location and the board's address
    const Location = () => {
        const [location, navigate] = useLocation(view);

        return (
            <p>
                {location().path} {navigate.href({ route: board, parameters: {} })}
            </p>
        );
    };

    return show(view, path, Location).textContent;
}

/** Render a part at a path of a view. */
function show(
    view: View,
    path: string,
    Part: () => JSX.Element,
    open: () => Promise<never> = refuse,
    tab = testBrowser(),
    host: ViewHost | null = null,
): HTMLElement {
    // move the tab to the address
    tab.navigation.assign(new URL(path, tab.navigation.currentEntry.url).href);

    // render the part
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Part />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: {
                        id: "installation-01996ab0-0000-7000-8000-000000000003",
                        name: "home",
                    },
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: view.name,
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root: ViewDescription.root(view.name, view),
                    universe: "https://destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: VISITOR,
                }),
                clients: () => new Map(),
                signal: new AbortController().signal,
                open,
                host,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );

    return element;
}

/** Declare a board and a route for every other path, as one view's own. */
function routes() {
    const board = defineRoute("/board", {
        title: t`Board`,
        component: async () => ({ default: () => <p /> }),
    });
    const any = defineRoute("/*path", {
        title: t`Any`,
        parameters: { path: schema.string() },
        component: async () => ({ default: () => <p /> }),
    });

    return { board, all: [board, any] };
}

test("read a main view's path at its root, and another view's below its name", () => {
    // declare a main view and a second view, each with a board
    const first = routes();
    const second = routes();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: first.all,
        component: async () => ({ default: () => <p /> }),
    });
    const side = defineView({
        name: "side",
        title: t`Side`,
        routes: second.all,
        component: async () => ({ default: () => <p /> }),
    });

    // read each view below its root
    expect([
        shown(main, first.board, "/tasks/today"),
        shown(side, second.board, "/side/tasks/today"),
    ]).toEqual(["/tasks/today /board", "/tasks/today /side/board"]);
});

test("keep the host's parameters in the addresses a page moves to", () => {
    // declare a main view with a board
    const first = routes();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: first.all,
        component: async () => ({ default: () => <p /> }),
    });

    // address the board from a page a shell opened on a panel, with a parameter of another owner
    const host = "host=https%3A%2F%2Fhome.example.test&category=main&panel=navigation";
    expect(shown(main, first.board, `/tasks?${host}&token=launch`)).toEqual(
        `/tasks /board?${host}`,
    );
});

test("keep a panel at the start beside an unknown path", () => {
    // declare a view of a start alone
    const start = defineRoute("/", {
        title: t`Start`,
        component: async () => ({ default: () => <p /> }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: [start],
        component: async () => ({ default: () => <p /> }),
    });
    const Route = () => {
        const [location] = useLocation(main);

        return <p>{location().route === start ? "start" : "other"}</p>;
    };

    // open an unknown path in a panel a shell mounts
    const { port1: port, port2 } = new MessageChannel();
    onTestFinished(() => port2.close());
    const element = show(main, "/missing", Route, refuse, testBrowser(), {
        kind: "mount",
        origin: "https://home.example.test",
        port,
        element: document.createElement("main"),
        url: "https://tasks.example.test/missing",
        category: "main",
        panel: "navigation",
    });

    expect(element.textContent).toBe("start");
});

test("hand a nested location its search, and write it back as a search", () => {
    // declare a host view nesting an app's location
    const app = defineRoute("/:app/*path", {
        title: t`App`,
        search: "wildcard",
        parameters: { app: schema.string(), path: schema.string() },
        component: async () => ({ default: () => <p /> }),
    });
    const host = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        state: schema.object({ filter: schema.string().default("all") }),
        routes: [app],
        component: async () => ({ default: () => <p /> }),
    });
    const Location = () => {
        const [location, navigate] = useLocation(host);

        return (
            <p>
                {JSON.stringify([location().texts, location().state])}{" "}
                {navigate.href({
                    route: app,
                    parameters: { app: "tasks", path: "phases?phase=trashed" },
                })}
            </p>
        );
    };

    // read the search into the app's wildcard, without its hosts' parameters
    const hosted = "host=https%3A%2F%2Fhome.example.test&name=main.wiki&log=debug";
    expect([
        show(host, "/pages/phases?phase=archived&filter=mine", Location).textContent,
        show(host, `/pages/phases?phase=archived&${hosted}`, Location).textContent,
    ]).toEqual([
        '[{"app":"pages","path":"phases?phase=archived&filter=mine"},{"filter":"all"}] /tasks/phases?phase=trashed',
        `[{"app":"pages","path":"phases?phase=archived"},{"filter":"all"}] /tasks/phases?phase=trashed&host=https%3A%2F%2Fhome.example.test`,
    ]);
});

test("list every scenario address parameter as a host's", () => {
    expect(SCENARIO_PARAMETERS).toEqual([
        ...Object.keys(ScenarioAddress.shape),
        TIME_PARAMETER,
        VIEW_PARAMETER,
    ]);
});

test("open at the first list, and keep the list's view in the query", () => {
    // declare tasks, listed at their plural without a root of their own
    const task = defineObject({
        name: "task",
        plural: "tasks",
        title: t`Tasks`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    });
    const tasks = defineRoute("/tasks", {
        collection: task,
        component: async () => ({ default: () => <p /> }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [task],
        routes: [tasks],
        component: async () => ({ default: () => <p /> }),
    });

    // show the list's path, its view, and the address of its board view
    const Location = () => {
        const [location, navigate] = useLocation(main);

        return (
            <p>
                {location().route.path} {location().query.layout ?? "first"}{" "}
                {navigate.href({ query: { layout: "board" } })}
            </p>
        );
    };

    // read the root as the list, and the list's view from the query
    expect([
        show(main, "/", Location).textContent,
        show(main, "/tasks?layout=board", Location).textContent,
    ]).toEqual(["/tasks first /tasks?layout=board", "/tasks board /tasks?layout=board"]);
});

test("read the address while its route's object loads", async () => {
    // declare notes by slug
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        key: "slug",
        fields: { slug: field.string() },
        access: { permissions: { read: none() } },
    });

    // open a note on its own route
    const opened = defineRoute("/:note", {
        parameters: { note },
        component: async () => ({ default: () => <p>Note</p> }),
    });

    // show the address beside the outlet
    const Address = () => {
        const [location] = useLocation(main);

        return (
            <p>
                {location().route.path} {location().texts["note"]}
            </p>
        );
    };
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [opened],
        component: async () => ({
            default: () => (
                <>
                    <Address />
                    <Outlet view={main} />
                </>
            ),
        }),
    });
    await main.preload();

    // show the address while the note never loads
    const element = show(
        main,
        "/groceries",
        () => <ViewContent view={main} />,
        () => new Promise<never>(() => {}),
    );
    expect(element.textContent).toEqual("/:note groceries");
});

test("read the current location", () => {
    // show a main view's location, reading both as the history moves
    const first = routes();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: first.all,
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const read: string[] = [];
    const Address = () => {
        const [location, navigate] = useLocation(main);
        const following = tab.navigation.on(() => {
            read.push(untrack(location).path, navigate.current().path);
        });
        onCleanup(() => following[Symbol.dispose]());

        return <p>{location().path}</p>;
    };
    show(main, "/tasks", Address, refuse, tab);
    tab.navigation.navigate(new URL("/board", tab.navigation.currentEntry.url).href, {
        history: "replace",
    });

    expect(read).toEqual(["/tasks", "/board"]);
});

test("mark a move while its page loads", async () => {
    // show a page that loads by its path, beside the path the history is at
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: routes().all,
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const answers = new Map(
        ["/tasks", "/board", "/notes"].map((path) => [path, Promise.withResolvers<string>()]),
    );
    const Content = (properties: { readonly path: string }) => {
        const text = createMemo(() => answers.get(properties.path)?.promise);

        return <p>{text()}</p>;
    };
    const Page = () => {
        const [location, navigate] = useLocation(main);

        return (
            <>
                <b>{navigate.current().path}</b>
                <Loading fallback="loading">
                    <Show when={location().path} keyed>
                        {(path) => <Content path={path} />}
                    </Show>
                </Loading>
            </>
        );
    };
    const element = show(main, "/tasks", Page, refuse, tab);
    const read = () => ({
        marked: element.querySelector("b")?.textContent,
        page: element.querySelector("p")?.textContent,
    });
    const move = (path: string) =>
        tab.navigation.navigate(new URL(path, tab.navigation.currentEntry.url).href, {
            history: "push",
        });
    answers.get("/tasks")?.resolve("Tasks");
    await vi.waitFor(() => expect(read()).toEqual({ marked: "/tasks", page: "Tasks" }));

    // move twice, the page staying until the last one loads
    move("/board");
    await vi.waitFor(() => expect(read()).toEqual({ marked: "/board", page: "Tasks" }));
    move("/notes");
    await vi.waitFor(() => expect(read()).toEqual({ marked: "/notes", page: "Tasks" }));

    // go back to a page that still loads
    tab.navigation.back();
    await vi.waitFor(() => expect(read()).toEqual({ marked: "/board", page: "Tasks" }));
    answers.get("/notes")?.resolve("Notes");
    answers.get("/board")?.resolve("Board");
    await vi.waitFor(() => expect(read()).toEqual({ marked: "/board", page: "Board" }));

    // stay for a refused move
    expect(() => move("https://example.com/")).toThrow(Error);
    await Promise.resolve();
    expect(read()).toEqual({ marked: "/board", page: "Board" });
});

test("follow only changes of the address", async () => {
    // follow a main view's location
    const first = routes();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: first.all,
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const followed: string[] = [];
    const Address = () => {
        const [location] = useLocation(main);
        createEffect(location, ({ path }) => void followed.push(path));

        return <p>{location().path}</p>;
    };
    show(main, "/tasks", Address, refuse, tab);
    flush();

    // select an object and scroll, then move
    const { key } = tab.navigation.currentEntry;
    LocationState.update(tab.navigation, key, { selection: [VISITOR] });
    flush();
    LocationState.update(tab.navigation, key, {
        scroll: { top: 120, anchor: null },
    });
    flush();
    tab.navigation.navigate(new URL("/board", tab.navigation.currentEntry.url).href, {
        history: "push",
    });

    await vi.waitFor(() => expect(followed).toEqual(["/tasks", "/board"]));
});

test("leave the list of a page behind", () => {
    // show one route for every folder
    const folders = defineRoute("/folders/:folder", {
        parameters: { folder: schema.string() },
        title: t`Folder`,
        component: async () => ({ default: () => <p /> }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: [folders],
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const moves: ((folder: string) => void)[] = [];
    const Page = () => {
        const [, navigate] = useLocation(main);
        moves.push((folder) => navigate({ route: folders, parameters: { folder } }));

        return <p />;
    };
    show(main, "/folders/trips", Page, refuse, tab);
    flush();

    // move to the same folder and to another one, each from a list and from none
    const list = { object: space.typeReference, within: {}, filter: {} };
    const listAfter = (before: typeof list | null, folder: string) => {
        const { key } = tab.navigation.currentEntry;
        LocationState.update(tab.navigation, key, { list: before });
        moves[0]?.(folder);
        flush();

        return LocationState.read(tab.navigation.currentEntry).list;
    };
    expect([
        listAfter(list, "trips"),
        listAfter(list, "recipes"),
        listAfter(null, "recipes"),
        listAfter(null, "trips"),
    ]).toEqual([list, undefined, null, null]);

    // move the same way from the lists of its sections
    const sectionsAfter = (folder: string) => {
        const { key } = tab.navigation.currentEntry;
        LocationState.update(tab.navigation, key, { sections: [list] });
        moves[0]?.(folder);
        flush();

        return LocationState.read(tab.navigation.currentEntry).sections;
    };
    expect([sectionsAfter("trips"), sectionsAfter("recipes")]).toEqual([[list], []]);
});

test("read the first page of another filter", () => {
    const list = { object: space.typeReference, within: { name: "home" }, filter: {}, limit: 200 };

    expect(LocationList.filtered(list, { name: "trips" })).toEqual({
        object: space.typeReference,
        within: { name: "home" },
        filter: { name: "trips" },
    });
});

test("read the first page of another layout", () => {
    // show a list that read four pages
    const tasks = defineRoute("/tasks", {
        title: t`Tasks`,
        component: async () => ({ default: () => <p /> }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: [tasks],
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const moves: ((query: ViewQueryChange) => void)[] = [];
    const Page = () => {
        const [, navigate] = useLocation(main);
        moves.push((query) => navigate({ query }));

        return <p />;
    };
    show(main, "/tasks", Page, refuse, tab);
    flush();
    const list = { object: space.typeReference, within: {}, filter: {} };
    const { key } = tab.navigation.currentEntry;
    LocationState.update(tab.navigation, key, { list: { ...list, limit: 200 } });

    // open a version beside it, then another layout
    const listAfter = (query: ViewQueryChange) => {
        moves[0]?.(query);
        flush();

        return LocationState.read(tab.navigation.currentEntry).list;
    };
    expect([listAfter({ version: "one" }), listAfter({ layout: "board" })]).toEqual([
        { ...list, limit: 200 },
        list,
    ]);
});

test("keep the objects a path alone opens in its entry, rendering its route once", async () => {
    // declare notes, and count each render of a note's route
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        fields: {},
        access: { permissions: { read: none() } },
    });
    let renders = 0;
    const opened = defineRoute("/:note", {
        parameters: { note },
        component: async () => ({
            default: () => {
                renders += 1;

                return <p>Note</p>;
            },
        }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [opened],
        component: async () => ({ default: () => <Outlet view={main} /> }),
    });
    await main.preload();

    // open a note by its path alone
    const id = "note-01996ab0-0000-7000-8000-000000000004";
    const tab = testBrowser();
    const element = show(main, `/${id}`, () => <ViewContent view={main} />, refuse, tab);
    await expect.poll(() => element.textContent).toBe("Note");

    // keep the note in the entry without a new route
    await expect
        .poll(() => tab.navigation.currentEntry.state)
        .toEqual({
            objects: {
                note: {
                    packageId: import.meta.destack.package.id,
                    type: "note",
                    scope: "space-01996ab0-0000-7000-8000-000000000005",
                    id,
                },
            },
            selection: [],
            focus: null,
            list: null,
            scroll: null,
            sections: [],
            details: null,
        });
    expect({ renders, url: tab.navigation.currentEntry.url }).toEqual({
        renders: 1,
        url: new URL(`/${id}`, tab.navigation.currentEntry.url).href,
    });
});

test("show each path's own objects, moving between paths alone", async () => {
    // declare notes, their route showing the note's identifier
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        fields: {},
        access: { permissions: { read: none() } },
    });
    const opened = defineRoute("/:note", {
        parameters: { note },
        component: async () => ({
            default: (properties: {
                readonly parameters: { readonly note: { readonly id: string } };
            }) => <p>{properties.parameters.note.id}</p>,
        }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [opened],
        component: async () => ({ default: () => <Outlet view={main} /> }),
    });
    await main.preload();

    // open one note by its path, then another by its path alone
    const first = "note-01996ab0-0000-7000-8000-000000000004";
    const second = "note-01996ab0-0000-7000-8000-000000000006";
    const tab = testBrowser();
    const element = show(main, `/${first}`, () => <ViewContent view={main} />, refuse, tab);
    await expect.poll(() => element.textContent).toBe(first);
    tab.navigation.navigate(new URL(`/${second}`, tab.navigation.currentEntry.url).href);

    // show the second note
    await expect.poll(() => element.textContent).toBe(second);
});

test("describe the shown route to the shell framing its view", async () => {
    // show the board route, an outlet inside the shell
    const { shell, documents } = await frameShell("/board");
    const { all } = routes();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: all,
        component: async () => ({ default: () => <p /> }),
    });
    show(main, "/board", () => (
        <ShellContext value={shell}>
            <Outlet view={main} />
        </ShellContext>
    ));

    // describe the board by its title, without an object
    await vi.waitFor(() => expect(documents).toHaveLength(1));
    expect(documents).toEqual([{ title: "Board", icon: null, object: null, creation: null }]);
});

test("show an own object through the shell on a modified click", async () => {
    // link a note from the view that shows notes, inside a shell
    const { shell, locations } = await frameShell("/");
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        fields: {},
        access: { permissions: { read: none() } },
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p /> }),
            }),
            defineRoute("/notes/:note", {
                parameters: { note },
                component: async () => ({ default: () => <p /> }),
            }),
        ],
        component: async () => ({ default: () => <p /> }),
    });
    const id = "note-01996ab0-0000-7000-8000-000000000004";
    const reference = note.reference("space-01996ab0-0000-7000-8000-000000000005", id);
    const Link = () => <a {...useLink(main).object(reference)}>Note</a>;
    const mount = framedMount(null);
    const element = show(main, "/", () => (
        <ViewMountContext value={() => mount}>
            <ShellContext value={shell}>
                <Link />
            </ShellContext>
        </ViewMountContext>
    ));

    // click it with Command, in the page as clicks reach the document
    document.body.append(element);
    onTestFinished(() => element.remove());
    const anchor = element.querySelector("a");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    anchor?.dispatchEvent(click);
    await vi.waitFor(() => expect(locations).toHaveLength(1));

    // expect the object's address at the shell, and a tab behind asked of the shell
    expect({
        href: anchor?.getAttribute("href"),
        isPrevented: click.defaultPrevented,
        locations,
    }).toEqual({
        href: `https://home.example.test/home/notes/${Identifier.compact(schema.identifier("note").parse(reference.id))}`,
        isPrevented: true,
        locations: [
            {
                location: {
                    installation: "home",
                    path: `/notes/${Identifier.compact(schema.identifier("note").parse(reference.id))}`,
                },
                placement: "backgroundTab",
            },
        ],
    });
});

test("link no person without a route", async () => {
    // link a user, an agent and a group from a view without routes of them, inside a shell
    const { shell } = await frameShell("/");
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p /> }),
            }),
        ],
        component: async () => ({ default: () => <p /> }),
    });
    const references = [principal.user, principal.agent, principal.group].map((kind) =>
        kind.reference(Scope.universe.id, `${kind.name}-01996ab0-0000-7000-8000-000000000006`),
    );
    const Links = () => {
        const link = useLink(main);

        return references.map((reference) => <a {...link.object(reference)}>{reference.type}</a>);
    };
    const mount = framedMount(null);
    const element = show(main, "/", () => (
        <ViewMountContext value={() => mount}>
            <ShellContext value={shell}>
                <Links />
            </ShellContext>
        </ViewMountContext>
    ));

    // expect an address of the group alone
    const anchors = [...element.querySelectorAll("a")];
    expect(anchors.map((anchor) => [anchor.textContent, anchor.hasAttribute("href")])).toEqual([
        ["user", false],
        ["agent", false],
        ["group", true],
    ]);
});

test("describe a view's start by its app once the shell tells it", async () => {
    // show a start route titled like another app
    const { shell, channel, documents } = await frameShell("/");
    const start = defineRoute("/", {
        title: t`Home`,
        component: async () => ({ default: () => <p /> }),
    });
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        routes: [start],
        component: async () => ({ default: () => <p /> }),
    });
    const tab = testBrowser();
    const outlet = () => (
        <ShellContext value={shell}>
            <Outlet view={main} />
        </ShellContext>
    );
    show(main, "/", outlet, refuse, tab);
    await vi.waitFor(() => expect(documents).toHaveLength(1));

    // tell the app it shows Pages
    channel.notify("installation.set", { title: "Pages", icon: { icon: "files" } });

    await vi.waitFor(() => expect(documents).toHaveLength(2));

    // open the trash at the start
    tab.navigation.navigate(new URL("/?phase=trashed", tab.navigation.currentEntry.url).href);

    // describe the start by its route, by its app, then by its route for a phase
    await vi.waitFor(() => expect(documents).toHaveLength(3));
    expect(documents.map((described) => described.title)).toEqual(["Home", "Pages", "Home"]);
});

test("place the objects the location opens as current in a panel", async () => {
    // declare notes, a panel showing the current note's identifier
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        fields: {},
        access: { permissions: { read: none() } },
    });
    const Current = () => {
        const actions = useActions();
        const type = { packageId: note.package.id, type: note.name };
        const current = () =>
            ObjectInput.nearest(actions.places(null), "current", type)[0]?.id ?? "none";

        return <p>{current()}</p>;
    };
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [
            defineRoute("/:note", {
                parameters: { note },
                component: async () => ({ default: () => <p /> }),
            }),
        ],
        panels: [
            {
                name: "outline",
                title: t`Outline`,
                region: "end",
                component: async () => ({ default: Current }),
            },
        ],
        component: async () => ({ default: () => <PanelOutlet view={main} name="outline" /> }),
    });
    await main.preload();

    // show the panel alone, then open a note in the tab's entry
    const scope = "space-01996ab0-0000-7000-8000-000000000005";
    const id = "note-01996ab0-0000-7000-8000-000000000004";
    const tab = testBrowser();
    const element = show(
        main,
        `/${id}`,
        () => <PanelOutlet view={main} name="outline" />,
        refuse,
        tab,
    );
    await expect.poll(() => element.textContent).toBe("none");
    tab.navigation.updateCurrentEntry({
        state: {
            objects: { note: note.reference(scope, id) },
            selection: [],
            focus: null,
            list: null,
            scroll: null,
            sections: [],
            details: null,
        },
    });

    // read the note as current in the panel
    await expect.poll(() => element.textContent).toBe(id);
});
