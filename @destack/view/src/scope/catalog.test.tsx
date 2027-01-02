import { destackTheme } from "@destack/theme/declare";
import { ViewErroredContext, ViewMount } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";
import { testWorld } from "../test/browser.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import {
    AccessContext,
    type Authorization,
    Caller,
    principal,
    relation,
    Relationship,
    through,
    union,
} from "@destack/access";
import { Transaction } from "@destack/db/database";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import {
    customizable,
    presentable,
    defineObject,
    definePackage,
    type Field,
    field,
    layout,
    Layout,
    ObjectConnectionState,
    type ObjectTotals,
    type ObjectType,
    Place,
    property,
    trashable,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import {
    ObjectConnection,
    ObjectQuery,
    ObjectRemote,
    Observable,
    Subscription,
} from "@destack/object/client";
import { DeviceReplica, type DeviceClient } from "@destack/object/device";
import type { ObjectReplica } from "@destack/object/client";
import { testIdentity, TestObjectStore, worldTelemetry } from "@destack/object/test";
import { canonicalize, Digest, schema } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { openSettingStore } from "@destack/setting/test";
import { arrangements } from "../setting/arrangement.ts";
import { type ObjectReference, Scope, SyncError } from "@destack/sync";
import type { JSX } from "@solidjs/web";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { defineRoute, defineRoutes, defineView } from "../declare/view.ts";
import { ShellContext } from "../frame/shell.tsx";
import { frameShell } from "../test/shell.ts";
import { LocationState, NotFound, Outlet, useLink, useLocation } from "../location/index.ts";
import { useLocale } from "../page/locale.ts";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { Boundary } from "../page/boundary.ts";
import { renderView } from "../page/mount.ts";
import { changed } from "../test/dom.ts";
import { For, Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { createMemo, createSignal } from "../solid/reactive.ts";
import { LayoutCatalog, LayoutQuery, useClient, useQuery } from "./index.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** A day in milliseconds. */
const DAY_MILLISECONDS = 86_400_000;

/** The space the cards and their saved layouts live in. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000011");

/** The person the page is for. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000012",
);

/** The open cards, as their type declares them. */
const OPEN = Layout.of({
    name: "open",
    title: t`Open`,
    where: { state: "open" },
    display: { kind: "list" },
});

/** Cards of a space by state, taking the space's properties. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t`title`),
            state: field
                .state({
                    initial: "open",
                    final: ["done"],
                    states: { open: { title: t`Open` }, done: { title: t`Done` } },
                    transitions: {
                        finish: { from: ["open"], to: "done", permission: "write" },
                    },
                })
                .labeled(t`state`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [customizable(), presentable({ layouts: [OPEN] })],
    },
    (method) => ({ create: method.create() }),
);

/** List fields as name and type. */
function described(fields: Readonly<Record<string, Field>>): string {
    return Object.entries(fields)
        .map(([name, each]) => `${name}:${each.type}`)
        .join(" ");
}

/** List a catalog's layouts, starred where the person arranged them, and its properties. */
function Layouts() {
    const catalog = new LayoutCatalog(card);
    const describe = () =>
        catalog
            .layouts()
            .map((each) => {
                const star = catalog.isArranged(each.name) ? "*" : "";

                return `${star}${each.name}:${each.display.kind}:${Layout.values(each).join(",")}`;
            })
            .join(" ");
    const client = useClient({ layout });
    const rows = useQuery(() => client.layout.findMany({ where: { name: "open" } }));
    const stored = () =>
        rows()
            .map((row) => `${row.layout.display.kind}:${Layout.values(row.layout).join(",")}`)
            .join(" ");
    const arrange = (kind: "list" | "board" | "timeline") => {
        // group the board alone, and leave the timeline's groups as they are
        const { groupBy, ...open } = catalog.layout("open");
        const groups = {
            list: undefined,
            board: [{ field: "state", by: "value" as const }],
            timeline: groupBy,
        }[kind];
        void catalog.arrange({
            ...open,
            display: { kind },
            ...(groups === undefined ? {} : { groupBy: groups }),
        });
    };
    const properties = () => `${described(catalog.properties())} | ${described(catalog.active())}`;
    const saved = () => {
        const reference = catalog.saved("open");

        return reference === undefined ? "" : `${reference.type}:${reference.id}`;
    };

    return (
        <>
            <output>{describe()}</output>
            <samp>{stored()}</samp>
            <data>{properties()}</data>
            <var>{saved()}</var>
            <button type="button" name="list" onClick={() => arrange("list")}>
                List
            </button>
            <button type="button" name="board" onClick={() => arrange("board")}>
                Board
            </button>
            <button type="button" name="timeline" onClick={() => arrange("timeline")}>
                Timeline
            </button>
            <button type="button" name="share" onClick={() => void catalog.share("open")}>
                Share
            </button>
            <button type="button" name="reset" onClick={() => void catalog.reset("open")}>
                Reset
            </button>
        </>
    );
}

test("list declared, saved and arranged layouts, sharing and resetting them", async () => {
    // open the space's cards and layouts offline, and follow the person's settings from their home
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    await using served = await openSettingStore({
        settings: [arrangements],
        scope: USER,
        simulation,
    });
    const person = await served.replicate(
        { setting, deviceSetting },
        { scope: USER.id, caller: USER },
    );

    // show the declared and derived layouts
    const clients = new Map<string, ObjectReplica>([
        [SPACE_ID, space],
        [USER.id, person],
    ]);
    const element = renderPage(() => <Layouts />, new ActionRegistry(), clients, tab);
    const output = () => element.querySelector("output")?.textContent;
    await changed(element, () => (output() ?? "") !== "", RENDER_MILLISECONDS);
    const declared = output();
    const variable = () => element.querySelector("var")?.textContent;
    const unsaved = variable();

    // save the open layout as a board by state, then show it as a list for the person
    const created = await space.layout.create({
        of: card.typeReference,
        name: "open",
        title: t`Open`,
        layout: { display: { kind: "board" }, groupBy: [{ field: "state", by: "value" }] },
    }).predicted;
    await changed(element, () => output() !== declared, RENDER_MILLISECONDS);
    const saved = output();
    const savedRow = variable();
    const press = async (name: string) => {
        const before = output();
        element.querySelector<HTMLButtonElement>(`button[name="${name}"]`)?.click();
        await changed(element, () => output() !== before, RENDER_MILLISECONDS);

        return output();
    };

    // read the list before its write reaches the person's home
    element.querySelector<HTMLButtonElement>('button[name="list"]')?.click();
    await Promise.resolve();
    const arranged = output();

    // share the person's list with the space, then arrange a board and a timeline and reset it
    const shared = await press("share");
    const rows = element.querySelector("samp")?.textContent;
    const boarded = await press("board");
    const listed = await press("timeline");
    const reset = await press("reset");

    // define a priority property of cards, which the catalog follows live
    const data = () => element.querySelector("data")?.textContent;
    const priority = await space.property.create({
        of: card.typeReference,
        key: "priority",
        name: "Priority",
        field: [{ builder: "enum", arguments: [["high", "low"]] }],
    }).predicted;
    await changed(element, () => (data() ?? " | ") !== " | ", RENDER_MILLISECONDS);
    const defined = data();

    // archive it: saved layouts still read it, new offers leave it out
    await space.property.archive({ id: priority.id }).predicted;
    await changed(element, () => data() !== defined, RENDER_MILLISECONDS);

    // list the declared layout, the saved board, the person's list, shared, a board again,
    //  a timeline cards do not offer, and reset
    expect([declared, saved, arranged, shared, boarded, listed, reset]).toEqual([
        "open:list:",
        "open:board:state",
        "*open:list:",
        "open:list:",
        "*open:board:state",
        "*open:list:",
        "open:list:",
    ]);

    // keep the shared list, without the board's groups, as the space's one saved layout of its name
    expect(rows).toEqual("list:");

    // reference the saved layout of the name, none while only its type declares it
    expect([unsaved, savedRow]).toEqual(["", `layout:${created.id}`]);

    // follow the property live: saved layouts still read an archived one, new offers leave it out
    expect([defined, data()]).toEqual([
        "properties.priority:enum | properties.priority:enum",
        "properties.priority:enum | ",
    ]);
});

/** Follow the cards of the space by their layout. */
function Cards() {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, { catalog: new LayoutCatalog(card), within: {} });

    return <output>{query.name()}</output>;
}

/** Select the done cards below totals of all cards, and filter them. */
function Selected(): JSX.Element {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, { catalog: new LayoutCatalog(card), within: {} });
    const done = { field: "title", where: { title: "Pears" }, title: "Pears" };

    return (
        <Loading fallback="loading">
            <output>{titlesOf(query.groups().flatMap(({ rows }) => rows))}</output>
            <data>{query.count()}</data>
            <button type="button" name="select" onClick={() => query.select(done)} />
            <button type="button" name="clear" onClick={() => query.select(undefined)} />
            <button
                type="button"
                name="filter"
                onClick={() => query.setFilter({ title: { ne: "Figs" } })}
            />
        </Loading>
    );
}

/** The view of the cards. */
const cards = defineView({
    name: "cards",
    title: t`Cards`,
    objects: [card, layout, property],
    routes: [defineRoute("/", { title: t`Cards`, component: async () => ({ default: Cards }) })],
    component: async () => ({ default: () => <Outlet view={cards} /> }),
});

test("place a saved layout as current once it loads", async () => {
    // save the open layout of the space
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    await using served = await openSettingStore({
        settings: [arrangements],
        scope: USER,
        simulation,
    });
    const person = await served.replicate(
        { setting, deviceSetting },
        { scope: USER.id, caller: USER },
    );
    const { id } = await space.layout.create({
        of: card.typeReference,
        name: "open",
        title: t`Open`,
        layout: { display: { kind: "board" }, groupBy: [{ field: "state", by: "value" }] },
    }).predicted;

    // read the page's places as its cards mount, then once their layouts load
    const actions = new ActionRegistry();
    const clients = new Map<string, ObjectReplica>([
        [SPACE_ID, space],
        [USER.id, person],
    ]);
    const element = renderPage(() => <Outlet view={cards} />, actions, clients, tab);
    const loading = Place.currents(actions.places(null));
    await changed(element, () => element.textContent === "open", RENDER_MILLISECONDS);

    expect({ loading, loaded: Place.currents(actions.places(null)) }).toEqual({
        loading: [],
        loaded: [layout.reference(SPACE_ID, id)],
    });
});

/** The view of the cards, each layout a place of its own. */
const sidebar = defineView({
    name: "sidebar",
    title: t`Places`,
    objects: [card, layout, property],
    routes: [
        defineRoute("/", { title: t`Start`, component: async () => ({ default: () => null }) }),
        defineRoutes(card, { list: async () => ({ default: Cards }) }).list,
    ],
    component: async () => ({ default: () => <Outlet view={sidebar} /> }),
});

test("title a place as the sidebar does, the first where the address picks none", async () => {
    // open the space's cards, whose type declares one layout
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    await using served = await openSettingStore({
        settings: [arrangements],
        scope: USER,
        simulation,
    });
    const person = await served.replicate(
        { setting, deviceSetting },
        { scope: USER.id, caller: USER },
    );
    const clients = new Map<string, ObjectReplica>([
        [SPACE_ID, space],
        [USER.id, person],
    ]);

    const open = async (query: string) => {
        const { shell, documents } = await frameShell("/cards");
        tab.navigation.assign(new URL(`/cards${query}`, tab.navigation.currentEntry.url).href);
        const closing = new AbortController();
        onTestFinished(() => closing.abort());
        const actions = new ActionRegistry();
        actions.attach(
            {
                open: ActionHost.closed,
                clients,
                scope: SPACE_ID,
                installation: "installation-1",
                person: USER,
            },
            closing.signal,
        );
        renderPage(
            () => (
                <ShellContext value={shell}>
                    <Outlet view={sidebar} />
                </ShellContext>
            ),
            actions,
            clients,
            tab,
        );
        await vi.waitFor(() => expect(documents.length > 0).toBe(true));

        return [...new Set(documents.map((each) => each.title))];
    };
    const declared = await open("");

    // save a second, then open the first, the saved one, one nobody saved, and the trash
    await space.layout.create({
        of: card.typeReference,
        name: "done",
        title: t`Done`,
        layout: { display: { kind: "list" }, where: { state: "done" } },
    }).predicted;
    const titles: string[][] = [];
    for (const query of ["", "?layout=done", "?layout=gone", "?phase=trashed"]) {
        titles.push(await open(query));
    }

    expect({ declared, titles }).toEqual({
        declared: ["Open"],
        titles: [["Open"], ["Done"], ["Open"], ["Cards"]],
    });
});

/** Show the name of the first layout, then of a picked one. */
function Picked(): JSX.Element {
    const catalog = new LayoutCatalog(card);

    return (
        <For each={[undefined, "late"]}>
            {(name) => (
                <Loading fallback="loading">
                    <output>{catalog.shown(name).name}</output>
                </Loading>
            )}
        </For>
    );
}

test("wait for a picked layout", async () => {
    // pick a layout the device lacks while its home does not answer
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const space = await openClient(
        testWorld().simulation.environment("view"),
        { card, layout, property },
        SPACE_ID,
        { ...ObjectRemote.unanswered(), connection },
    );
    await space.layout.create({
        of: card.typeReference,
        name: "done",
        title: t`Done`,
        layout: { display: { kind: "list" } },
    }).predicted;
    const element = await renderSpace(() => <Picked />, space);
    await expect.poll(() => element.textContent).toBe("openloading");

    // show the first once the home is offline
    const outage = SyncError.of(
        "CONNECTION_UNAVAILABLE",
        "connection 'space' is unavailable: the network is down",
    );
    connection.set(ObjectConnectionState.offline(outage));
    await expect.poll(() => element.textContent).toBe("openopen");
});

/** Show the titles of the layouts of a type that declares none. */
function Derived(): JSX.Element {
    const catalog = new LayoutCatalog(layout);
    const locale = useLocale();
    const titles = () =>
        catalog.layouts().map(({ name }) => {
            const title = catalog.title(name);

            return `${name}:${title === undefined ? "-" : locale().render(title)}`;
        });

    return <output>{titles().join(" ")}</output>;
}

test("skip an undeclared default title", async () => {
    const space = await openClient(
        testWorld().simulation.environment("view"),
        { card, layout, property },
        SPACE_ID,
    );
    const element = await renderSpace(() => <Derived />, space);

    await expect.poll(() => element.textContent).toBe("table:- list:List gallery:Gallery");
});

/** List titles. */
function titlesOf(rows: readonly { readonly title: string }[]): string {
    return rows.map((row) => row.title).join();
}

/** Show the cards with a title as rows and in groups, and move on to another title. */
function Titled(): JSX.Element {
    const [title, setTitle] = createSignal("Apples");
    const next = () => setTitle((current) => (current === "Apples" ? "Bread" : "Cherries"));
    const client = useClient({ card });
    const found = useQuery(() => client.card.findMany({ where: { title: title() } }));
    const groups = useQuery(() => client.card.groups({ layout: OPEN, where: { title: title() } }));

    return (
        <>
            <Loading fallback="loading">
                <output>{titlesOf(found())}</output>
            </Loading>
            <data>{found.status()}</data>
            <Loading fallback="loading">
                <samp>{titlesOf(groups().flatMap(({ rows }) => rows))}</samp>
            </Loading>
            <var>{groups.status()}</var>
            <button type="button" onClick={next} />
        </>
    );
}

/** Show the cards by the layout the address picks, and move on to the layout of the done. */
function Laid(): JSX.Element {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, { catalog: new LayoutCatalog(card), within: {} });
    const [, navigate] = useLocation(laid);

    return (
        <Loading fallback="loading">
            <output>{titlesOf(query.groups().flatMap(({ rows }) => rows))}</output>
            <data>{query.groups.status()}</data>
            <button type="button" onClick={() => navigate({ query: { layout: "done" } })} />
        </Loading>
    );
}

/** The view of the cards by layout. */
const laid = defineView({
    name: "laid",
    title: t`Cards`,
    objects: [card, layout, property],
    routes: [defineRoute("/", { title: t`Cards`, component: async () => ({ default: Laid }) })],
    component: async () => ({ default: () => <Outlet view={laid} /> }),
});

/** Render over a space with an open card, whose server is online without an answer yet. */
async function renderPending(part: () => JSX.Element): Promise<HTMLElement> {
    // open the space
    const environment = testWorld().simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID, {
        ...ObjectRemote.unanswered(),
        connection: new Observable(ObjectConnectionState.online),
    });

    // add a card, a layout of the done and a property, which the page reads before it shows
    await space.card.create({ title: "Apples" }).predicted;
    await space.layout.create({
        of: card.typeReference,
        name: "done",
        title: t`Done`,
        layout: { where: { state: "done" }, display: { kind: "list" } },
    }).predicted;
    await space.property.create({
        of: card.typeReference,
        key: "size",
        name: "Size",
        field: [{ builder: "string", arguments: [] }],
    }).predicted;

    return renderSpace(part, space);
}

/** Render over a space beside its person's settings, as a server answers them. */
async function renderSpace(part: () => JSX.Element, space: ObjectReplica): Promise<HTMLElement> {
    const { simulation, tab } = testWorld();
    const served = await openSettingStore({ settings: [arrangements], scope: USER, simulation });
    onTestFinished(async () => await served[Symbol.asyncDispose]());
    const person = await served.replicate(
        { setting, deviceSetting },
        { scope: USER.id, caller: USER },
    );
    const clients = new Map<string, ObjectReplica>([
        [SPACE_ID, space],
        [USER.id, person],
    ]);

    return renderPage(part, new ActionRegistry(), clients, tab);
}

/** The view of the cards with a selection. */
const selecting = defineView({
    name: "selecting",
    title: t`Cards`,
    objects: [card, layout, property],
    routes: [defineRoute("/", { title: t`Cards`, component: async () => ({ default: Selected }) })],
    component: async () => ({ default: () => <Outlet view={selecting} /> }),
});

test("list a selection alone below whole totals", async () => {
    // show three cards
    const environment = testWorld().simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    for (const title of ["Apples", "Pears", "Figs"]) {
        await space.card.create({ title }).predicted;
    }
    const element = await renderSpace(() => <Outlet view={selecting} />, space);
    const press = (name: string) =>
        element.querySelector<HTMLElement>(`button[name=${name}]`)?.click();
    const shown = () => [
        element.querySelector("output")?.textContent,
        element.querySelector("data")?.textContent,
    ];
    await expect.poll(shown).toEqual(["Apples,Pears,Figs", "3"]);

    // list one alone, then all again
    press("select");
    await expect.poll(shown).toEqual(["Pears", "3"]);
    press("clear");
    await expect.poll(shown).toEqual(["Apples,Pears,Figs", "3"]);

    // drop the selection once the filter changes
    press("select");
    await expect.poll(shown).toEqual(["Pears", "3"]);
    press("filter");
    await expect.poll(shown).toEqual(["Apples,Pears", "2"]);
});

test("drop the rows of the last filter before its answer", async () => {
    // show the cards with one title
    const element = await renderPending(() => <Titled />);
    await expect.poll(() => element.textContent).toBe("ApplespendingApplespending");

    // filter twice at once, last to a card the device does not have
    const button = element.querySelector("button");
    button?.click();
    button?.click();
    await expect.poll(() => element.textContent).toBe("pendingpending");
});

test("drop the rows of the last layout before its answer", async () => {
    // show the open cards, then the done ones, which the device does not have
    const element = await renderPending(() => <Outlet view={laid} />);
    await expect.poll(() => element.textContent).toBe("Applespending");
    element.querySelector("button")?.click();

    await expect.poll(() => element.textContent).toBe("pending");
});

/** Show the address's layout beside its count, the done cards' as the given read answers it. */
function countView(done: Promise<never>) {
    // count the open cards from the device, and the done ones by the read
    const Counted = (): JSX.Element => {
        const client = useClient({ card });
        const query = new LayoutQuery(
            {
                groups: (options) => client.card.groups(options),
                facet: (options) => client.card.facet(options),
                countBy: (options) => client.card.countBy(options),
                totalsBy: (options) => client.card.totalsBy(options),
                totals: (options) => {
                    const { object, options: asked, connection } = client.card.totals(options);
                    const never = Subscription.from<ObjectTotals>({
                        ready: done,
                        read: () => done,
                        latest: () => undefined,
                        watch: async function* () {
                            yield await done;
                        },
                        close: async () => {},
                    });

                    return options.layout.name === "done"
                        ? ObjectQuery.of(object, asked, connection, () => never)
                        : client.card.totals(options);
                },
            },
            { catalog: new LayoutCatalog(card), within: {} },
        );
        const [, navigate] = useLocation(view);

        return (
            <>
                <output>{query.name()}</output>
                <Boundary ungranted="show" fallback={() => <var>failed</var>}>
                    <Loading fallback="counting">
                        <var>{query.count()}</var>
                    </Loading>
                </Boundary>
                <button type="button" onClick={() => navigate({ query: { layout: "done" } })} />
            </>
        );
    };

    // show it at the view's one route
    const view = defineView({
        name: "counted",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Counted }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });

    return view;
}

/** Show how many cards of each group it read, with a button that reads more. */
function Grouped(): JSX.Element {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, { catalog: new LayoutCatalog(card), within: {} });
    query.register();

    return (
        <Loading fallback="loading">
            <For each={query.groups()} keyed={(group) => group.key}>
                {(group) => (
                    <button type="button" onClick={() => query.more(group()).fetchNext()}>
                        {`${group().key}:${group().rows.length}${query.more(group()).hasNext() ? "+" : ""} `}
                    </button>
                )}
            </For>
        </Loading>
    );
}

test("read the first cards of each group, then more", async () => {
    // show the cards by state
    const view = defineView({
        name: "grouped",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Grouped }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });

    // serve 120 open cards and a done one, grouped by state
    const { simulation } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [card] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [USER],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate(
        { card, layout, property },
        { scope: SPACE_ID, caller: USER },
    );
    await space.layout.create({
        of: card.typeReference,
        name: "open",
        title: t`State`,
        layout: { display: { kind: "list" }, groupBy: [{ field: "state", by: "value" }] },
    });
    await space.card.create({ title: "Bread", state: "done" });
    for (let index = 0; index < 120; index++) {
        await space.card.create({ title: `Card ${index}` });
    }
    const element = await renderSpace(() => <Outlet view={view} />, space);
    await expect.poll(() => element.textContent).toBe('"open":50+ "done":1 ');

    // read more twice, the second time asking for more than there are
    element.querySelector("button")?.click();
    await expect.poll(() => element.textContent).toBe('"open":100+ "done":1 ');
    element.querySelector("button")?.click();
    await expect.poll(() => element.textContent).toBe('"open":120 "done":1 ');

    // leave the page and come back to as many
    const { navigation } = testWorld().tab;
    const { url } = navigation.currentEntry;
    navigation.navigate(`${url}?layout=other`);
    await expect.poll(() => element.textContent).toBe('"open":50+ "done":1 ');
    navigation.back();
    await expect.poll(() => element.textContent).toBe('"open":120 "done":1 ');
});

/** Render the titles with a text, and a button that filters them. */
function Titles(properties: { readonly name: string; readonly text: string }): JSX.Element {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, {
        catalog: new LayoutCatalog(card),
        within: { title: { ilike: `%${properties.text}%` } },
    });
    const titles = () => query.groups().flatMap((group) => group.rows.map(({ title }) => title));

    return (
        <button
            type="button"
            name={properties.name}
            onClick={() => query.setFilter({ title: { ilike: "%r%" } })}
        >
            <Loading fallback="loading">
                <span>{titles().toSorted().join()}</span>
            </Loading>
        </button>
    );
}

/** Render the titles with an a twice, and those with an l. */
function Sections(): JSX.Element {
    return (
        <>
            <Titles name="a" text="a" />
            <Titles name="same" text="a" />
            <Titles name="l" text="l" />
        </>
    );
}

test("filter the lists of a page's sections apart", async () => {
    // show three lists of cards
    const view = defineView({
        name: "sections",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Sections }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });
    const { simulation, tab } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [card] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [USER],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate(
        { card, layout, property },
        { scope: SPACE_ID, caller: USER },
    );
    for (const title of ["Bread", "Flour", "Milk", "Salt"]) {
        await space.card.create({ title });
    }
    const element = await renderSpace(() => <Outlet view={view} />, space);
    const read = () => [...element.querySelectorAll("button")].map((each) => each.textContent);
    await expect.poll(read).toEqual(["Bread,Salt", "Bread,Salt", "Flour,Milk,Salt"]);

    // filter one list, which the equal one follows
    element.querySelector<HTMLButtonElement>('button[name="a"]')?.click();
    await expect.poll(read).toEqual(["Bread", "Bread", "Flour,Milk,Salt"]);

    // filter the other one too, and leave the page without a list of its own
    element.querySelector<HTMLButtonElement>('button[name="l"]')?.click();
    await expect.poll(read).toEqual(["Bread", "Bread", "Flour"]);
    const { list, sections } = LocationState.read(tab.navigation.currentEntry);
    const filtered = { object: card.typeReference, filter: { title: { ilike: "%r%" } } };
    expect({ list, sections }).toEqual({
        list: null,
        sections: [
            { ...filtered, within: { title: { ilike: "%a%" } } },
            { ...filtered, within: { title: { ilike: "%l%" } } },
        ],
    });
});

test("show the next layout before its count, and the failure of the count", async () => {
    // show the open card and its count
    const { promise: done, reject } = Promise.withResolvers<never>();
    const view = countView(done);
    const element = await renderPending(() => <Outlet view={view} />);
    await expect.poll(() => element.textContent).toBe("open1");

    // show the next layout beside the last count until its own fails
    element.querySelector("button")?.click();
    await expect.poll(() => element.textContent).toBe("done1");
    reject(new TypeError("the count is gone"));
    await expect.poll(() => element.textContent).toBe("donefailed");
    const captured = worldTelemetry(testWorld().tab).take();
    expect(captured.map(({ message }) => message)).toEqual(["the count is gone"]);
});

/** Render a part of the cards' page over some open scopes. */
function renderPage(
    part: () => JSX.Element,
    actions: ActionRegistry,
    clients: ReadonlyMap<string, ObjectReplica>,
    tab: ReturnType<typeof testWorld>["tab"],
): HTMLElement {
    const element = document.createElement("main");
    onTestFinished(
        renderView(part, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: {
                        id: "installation-01996ab0-0000-7000-8000-000000000013",
                        name: "home",
                    },
                    space: SPACE_ID,
                    account: "account-01996ab0-0000-7000-8000-000000000014",
                    address: "@example",
                    view: "cards",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root: "",
                    universe: "https://destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: USER,
                }),
                clients: () => new Map(clients),
                signal: new AbortController().signal,
                open: (scope) => {
                    throw new TypeError(`a test page opens no '${scope}'`);
                },
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );

    return element;
}

/** Open a space's objects offline, predicting every change locally. */
async function openClient<const Objects extends Readonly<Record<string, ObjectType>>>(
    environment: ReturnType<ReturnType<typeof testWorld>["simulation"]["environment"]>,
    objects: Objects,
    scope: string,
    remote: ObjectRemote = ObjectRemote.unanswered(),
): Promise<DeviceClient<Objects>> {
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, scope, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope,
        caller: USER,
        device: principal.device.reference(
            Scope.universe.id,
            "device-01996ab0-0000-7000-8000-000000000015",
        ),
        remote,
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // record the space's scope, so its queries read the space
    await new TestAccess(storage.database, environment).replicateScope(
        principal.space.reference(Scope.universe.id, scope),
        principal.space,
    );

    return client;
}

test("split cards by their day, moving on at midnight", async () => {
    // group the cards by day
    const view = defineView({
        name: "days",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Grouped }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });
    const { simulation } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [card] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [USER],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate(
        { card, layout, property },
        { scope: SPACE_ID, caller: USER },
    );
    await space.layout.create({
        of: card.typeReference,
        name: "open",
        title: t`Days`,
        layout: {
            display: { kind: "list" },
            groupBy: [{ field: "createdAt", by: "relative" }],
            orderBy: { createdAt: "desc" },
        },
    });

    // make 40 cards on one day and 30 on the next
    for (let index = 0; index < 40; index++) {
        await space.card.create({ title: `Card ${index}` });
    }
    await simulation.jump(simulation.clock.now() + DAY_MILLISECONDS);
    for (let index = 40; index < 70; index++) {
        await space.card.create({ title: `Card ${index}` });
    }

    // read the first 50 and the rest
    const element = await renderSpace(() => <Outlet view={view} />, space);
    await expect.poll(() => element.textContent).toBe('"today":30 "yesterday":20+ ');
    element.querySelector<HTMLElement>("button:last-of-type")?.click();
    await expect.poll(() => element.textContent).toBe('"today":30 "yesterday":40 ');

    // move the groups on a day later
    await simulation.jump(simulation.clock.now() + DAY_MILLISECONDS);
    await expect.poll(() => element.textContent).toBe('"yesterday":30 "last-7-days":40 ');
});

/** A folder with a trash. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t`title`) },
        access: {
            relations: { reader: { subjects: [principal.user], grantedBy: "write" } },
            permissions: {
                read: union(relation("reader"), through("scope", "read")),
                write: through("scope", "write"),
            },
        },
        traits: [trashable({ by: "write" })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({ permission: "write" }),
    }),
);

/** Open the page of a folder for the person, and count the attempts to show it. */
async function openFolder(owner: ObjectReference) {
    // show a folder
    let attempts = 0;
    const Opened = (properties: {
        readonly parameters: { readonly folder: ObjectReference };
    }): JSX.Element => {
        attempts += 1;
        const client = useClient({ folder });
        const id = () => folder.identifier(properties.parameters.folder.id);
        const shown = useQuery(() => client.folder.findFirst({ where: { id: id() } }));

        return (
            <Show when={shown()} fallback={<NotFound object={properties.parameters.folder} />}>
                {(row) => <p>{row().title}</p>}
            </Show>
        );
    };
    const opened = defineRoute("/folders/:folder", {
        parameters: { folder },
        component: async () => ({ default: Opened }),
    });
    const { simulation } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [folder] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [owner],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate({ folder }, { scope: SPACE_ID, caller: USER });
    const others = await store.replicate({ folder }, { scope: SPACE_ID, caller: owner });
    const { id } = await others.folder.create({ title: "Trip" });
    const Start = (): JSX.Element => {
        const link = useLink(view);
        const parameters = { folder: folder.reference(SPACE_ID, id) };

        return <a {...link({ route: opened, parameters })}>Open</a>;
    };
    const view = defineView({
        name: "folders",
        title: t`Folders`,
        objects: [folder],
        routes: [
            defineRoute("/", { title: t`Folders`, component: async () => ({ default: Start }) }),
            opened,
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });
    const element = await renderSpace(
        () => (
            <ViewErroredContext value={(failed) => <var>{failed.failure?.code}</var>}>
                <Outlet view={view} />
            </ViewErroredContext>
        ),
        space,
    );
    await expect.poll(() => element.textContent).toBe("Open");

    // read the title, or the failure
    const open = () => element.querySelector("a")?.click();
    const shown = () => element.querySelector("p, var")?.textContent;
    const count = () => {
        const counted = attempts;
        attempts = 0;

        return counted;
    };

    return { store, space, id, open, shown, count };
}

test("show a route again once its object leaves the trash", async () => {
    // open a folder
    const { space, id, open, shown, count } = await openFolder(USER);
    const { simulation } = testWorld();
    open();
    await expect.poll(shown).toBe("Trip");
    count();

    // delete it, and try once more for its row in the trash, which builds the page twice
    await space.folder.delete({ id });
    await expect.poll(shown).toBe("SERVICE_UNAVAILABLE");
    await simulation.sleep(100);
    const left = count();

    // restore it
    await space.folder.restore({ id });
    await expect.poll(shown).toBe("Trip");
    expect({ left, restored: count() }).toEqual({ left: 2, restored: 2 });
});

test("show a route again each time its object is shared", async () => {
    // share a folder with the person, and open it
    const owner = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000016",
    );
    const { store, id, open, shown } = await openFolder(owner);
    const { simulation } = testWorld();
    const change = async (write: (authorization: Authorization) => Promise<unknown>) => {
        const transaction = await Transaction.open(store.database);
        await write(
            await store.store.authorize(
                transaction,
                SPACE_ID,
                AccessContext.of(Caller.of(owner), simulation.clock.now()),
            ),
        );
        await transaction.commit();
    };
    const object = folder.reference(SPACE_ID, id);
    const share = async () =>
        await change(async (authorization) => {
            const granted = { object, relation: "reader", subject: USER } as const;
            ({ id: shared } = await Relationship.grant(granted, authorization));
        });
    let shared = "";
    await share();
    open();
    await expect.poll(shown).toBe("Trip");

    // end the sharing and share it again, twice
    const seen: unknown[] = [];
    const round = async () => {
        await change(async (authorization) => {
            await Relationship.revoke(object, shared, authorization);
        });
        await expect.poll(shown).toBe("NOT_FOUND");
        await simulation.sleep(100);
        seen.push(shown());
        await share();
        await expect.poll(shown).toBe("Trip");
        seen.push(shown());
    };
    await round();
    await round();
    expect(seen).toEqual(["NOT_FOUND", "Trip", "NOT_FOUND", "Trip"]);
});

/** Show each layout as a component of its own, whose state an earlier component reads. */
function Tabs(): JSX.Element {
    const catalog = new LayoutCatalog(card);
    const [read, setRead] = createSignal<(() => { readonly kind: string }) | undefined>(undefined, {
        ownedWrite: true,
    });
    const shown = createMemo(() => read()?.().kind);
    const Tab = (properties: { readonly layout: Layout }): JSX.Element => {
        // join the tabs with state of its own
        const own = createMemo(() => ({ kind: properties.layout.display.kind }));
        setRead(() => own);

        return <b>{properties.layout.name}</b>;
    };

    return (
        <>
            <For each={catalog.layouts()}>{(each) => <Tab layout={each} />}</For>
            <output>{shown()}</output>
            <button
                type="button"
                onClick={() =>
                    void catalog.arrange({
                        ...catalog.layout("open"),
                        display: { kind: "board" },
                        groupBy: [{ field: "state", by: "value" }],
                    })
                }
            />
        </>
    );
}

/** Show the open cards' display, groups and order, and arrange each change in turn. */
function Switched(): JSX.Element {
    const catalog = new LayoutCatalog(card);
    const steps: readonly Partial<Layout>[] = [
        { groupBy: [{ field: "createdAt", by: "relative" }], orderBy: { createdAt: "desc" } },
        { display: { kind: "board" } },
        { fields: ["title"] },
        { display: { kind: "chart", form: "line" } },
        { display: { kind: "list" } },
    ];
    const arrange = (change: Partial<Layout>) =>
        void catalog.arrange(card.fit({ ...catalog.layout("open"), ...change }));
    const shown = () => {
        const { display, groupBy = [] } = catalog.layout("open");

        return `${display.kind} ${groupBy.map(({ field: name, by }) => `${name}:${by}`).join(",")}`;
    };

    return (
        <>
            <output>{shown()}</output>
            <For each={steps}>
                {(step) => <button type="button" onClick={() => arrange(step)} />}
            </For>
        </>
    );
}

test("restore the groups of a list after a board", async () => {
    // group the cards by their creation, then draw a board, change its fields, and draw others
    const environment = testWorld().simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    const element = await renderSpace(() => <Switched />, space);
    const output = () => element.querySelector("output")?.textContent;
    await expect.poll(output).toBe("list ");
    const seen: (string | undefined)[] = [];
    for (const button of element.querySelectorAll("button")) {
        button.click();
        await environment.clock.sleep(0);
        seen.push(output());
    }

    expect(seen).toEqual([
        "list createdAt:relative",
        "board state:value",
        "board state:value",
        "chart createdAt:relative",
        "list createdAt:relative",
    ]);
});

test("keep the arranged layout and its component until the setting arrives", async () => {
    // show the declared layout
    const environment = testWorld().simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    const element = await renderSpace(() => <Tabs />, space);
    const output = () => element.querySelector("output")?.textContent;
    await expect.poll(output).toBe("list");

    // record what each change shows
    const seen = [output()];
    const observer = new MutationObserver(() => {
        if (output() !== seen.at(-1)) {
            seen.push(output());
        }
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });

    // arrange it, then let its setting arrive
    element.querySelector("button")?.click();
    await expect.poll(output).toBe("board");
    for (let turn = 0; turn < 50; turn += 1) {
        await environment.clock.sleep(0);
    }
    observer.disconnect();
    expect(seen).toEqual(["list", "board"]);
});

test("share an arranged layout before its home answers", async () => {
    // follow the person's settings from a home that answers late
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    await using served = await openSettingStore({
        settings: [arrangements],
        scope: USER,
        simulation,
    });
    const answered = Promise.withResolvers<void>();
    const push = Reflect.get(ObjectConnection.prototype, "push");
    const held = vi.spyOn(ObjectConnection.prototype, "push").mockImplementation(async function (
        this: ObjectConnection,
        ...change: Parameters<ObjectConnection["push"]>
    ) {
        await answered.promise;

        return await push.apply(this, change);
    });
    onTestFinished(() => held.mockRestore());
    const person = await served.replicate(
        { setting, deviceSetting },
        { scope: USER.id, caller: USER },
    );
    const clients = new Map<string, ObjectReplica>([
        [SPACE_ID, space],
        [USER.id, person],
    ]);
    const element = renderPage(() => <Layouts />, new ActionRegistry(), clients, tab);
    const output = () => element.querySelector("output")?.textContent;
    await expect.poll(output).toBe("open:list:");

    // arrange the layout, then share it
    element.querySelector<HTMLButtonElement>('button[name="board"]')?.click();
    await expect.poll(output).toBe("*open:board:state");
    element.querySelector<HTMLButtonElement>('button[name="share"]')?.click();
    await expect.poll(output).toBe("open:board:state");

    // let the home answer both
    answered.resolve();
});

/** Show the layouts as components, counting each one made, and arrange the first in steps. */
function Marks(properties: { readonly onMake: () => void }): JSX.Element {
    const catalog = new LayoutCatalog(card);
    const Mark = (each: { readonly layout: Layout }): JSX.Element => {
        properties.onMake();

        return <b>{canonicalize(each.layout)}</b>;
    };
    const arrange = (change: Partial<Layout>) =>
        void catalog.arrange({ ...catalog.layout("open"), ...change });

    return (
        <>
            <For each={catalog.layouts()}>{(each) => <Mark layout={each} />}</For>
            <output>{canonicalize(catalog.layout("open"))}</output>
            <button
                type="button"
                name="group"
                onClick={() =>
                    arrange({
                        display: { kind: "board" },
                        groupBy: [{ field: "state", by: "value" }],
                        fields: ["title", "state"],
                    })
                }
            />
            <button
                type="button"
                name="sort"
                onClick={() => arrange({ orderBy: { title: "desc" }, fields: ["state"] })}
            />
            <button type="button" name="reset" onClick={() => void catalog.reset("open")} />
        </>
    );
}

test("change a layout in its component, without changing the declared one", async () => {
    // show the declared layout
    const environment = testWorld().simulation.environment("view");
    const space = await openClient(environment, { card, layout, property }, SPACE_ID);
    let made = 0;
    const element = await renderSpace(() => <Marks onMake={() => (made += 1)} />, space);
    const read = () => [...element.querySelectorAll("b, output")].map((each) => each.textContent);
    const click = (name: string) =>
        element.querySelector<HTMLButtonElement>(`button[name="${name}"]`)?.click();
    const shows = (change: Partial<Layout>) => {
        const text = canonicalize({ ...OPEN, ...change });

        return expect.poll(read).toEqual([text, text]);
    };
    const declared = canonicalize(OPEN);
    await shows({});
    const mark = element.querySelector("b");

    // arrange it twice, then drop the arrangement
    const grouped = {
        display: { kind: "board" },
        groupBy: [{ field: "state", by: "value" }],
    } as const;
    click("group");
    await shows({ ...grouped, fields: ["title", "state"] });
    click("sort");
    await shows({ ...grouped, fields: ["state"], orderBy: { title: "desc" } });
    click("reset");
    await shows({});

    expect({
        made,
        isSame: element.querySelector("b") === mark,
        declared: canonicalize(OPEN),
    }).toEqual({ made: 1, isSame: true, declared });
});

/** Show two cards, and a third beside them that it does not count. */
function Beside(): JSX.Element {
    const client = useClient({ card });
    const query = new LayoutQuery(client.card, {
        catalog: new LayoutCatalog(card),
        within: { title: { in: ["Milk", "Salt"] } },
        beside: { title: "Bread" },
    });
    const titles = () =>
        query.groups().flatMap((group) => group.leaves().flatMap(({ rows }) => rows));

    return (
        <Loading fallback="loading">
            {`${titles()
                .map(({ title }) => title)
                .toSorted()
                .join()} ${query.count()}`}
        </Loading>
    );
}

test("list cards beside those counted", async () => {
    const view = defineView({
        name: "beside",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Beside }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });

    // serve three cards
    const { simulation } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [card] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [USER],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate(
        { card, layout, property },
        { scope: SPACE_ID, caller: USER },
    );
    await space.card.create({ title: "Bread" });
    await space.card.create({ title: "Milk" });
    await space.card.create({ title: "Salt" });
    const element = await renderSpace(() => <Outlet view={view} />, space);

    await expect.poll(() => element.textContent).toBe("Bread,Milk,Salt 2");
});

test("defer the empty check until the list has no rows", async () => {
    // count how many times the layout asks for a single-row existence probe
    let probes = 0;
    const Probed = (): JSX.Element => {
        const client = useClient({ card });
        const query = new LayoutQuery(
            {
                groups: (options) => {
                    if (options.limit === 1) {
                        probes += 1;
                    }

                    return client.card.groups(options);
                },
                totals: (options) => client.card.totals(options),
                facet: (options) => client.card.facet(options),
                countBy: (options) => client.card.countBy(options),
                totalsBy: (options) => client.card.totalsBy(options),
            },
            { catalog: new LayoutCatalog(card), within: {} },
        );
        const rows = () =>
            query.groups().flatMap((group) => group.leaves().flatMap((leaf) => leaf.rows));

        return (
            <Loading fallback="loading">
                <Show
                    when={query.isEmpty() && query.groups.status() === "complete"}
                    fallback={<output>{`${rows().length}:shown`}</output>}
                >
                    <output>{`${rows().length}:${String(query.isNone())}`}</output>
                </Show>
                <button type="button" onClick={() => query.setFilter({ title: "Missing" })} />
            </Loading>
        );
    };
    const view = defineView({
        name: "probed",
        title: t`Cards`,
        objects: [card, layout, property],
        routes: [
            defineRoute("/", { title: t`Cards`, component: async () => ({ default: Probed }) }),
        ],
        component: async () => ({ default: () => <Outlet view={view} /> }),
    });

    // serve one card, then filter it out so the empty check runs
    const { simulation } = testWorld();
    const store = await TestObjectStore.open({
        packages: [objectPackage, definePackage({ ...testIdentity, objects: [card] })],
        scope: principal.space.reference(Scope.universe.id, SPACE_ID),
        owners: [USER],
        simulation,
    });
    onTestFinished(async () => await store[Symbol.asyncDispose]());
    const space = await store.replicate(
        { card, layout, property },
        { scope: SPACE_ID, caller: USER },
    );
    await space.card.create({ title: "Bread" });
    const element = await renderSpace(() => <Outlet view={view} />, space);

    // non-empty list never subscribes to the limit: 1 probe
    await expect.poll(() => element.querySelector("output")?.textContent).toBe("1:shown");
    expect(probes).toBe(0);

    // filtering to zero rows subscribes lazily and still finds the unfiltered card
    element.querySelector("button")?.click();
    await expect.poll(() => element.querySelector("output")?.textContent).toBe("0:false");
    expect(probes).toBeGreaterThan(0);
});
