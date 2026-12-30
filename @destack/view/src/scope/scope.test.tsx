import { destackTheme } from "@destack/theme/declare";
import { ViewMount } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";
import { organization, space, user } from "@destack/account/object";
import { testWorld } from "../test/browser.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { none, principal, relation } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import {
    defineObject,
    field,
    ObjectConnectionState,
    ObjectSync,
    ObjectDescription,
    ObjectError,
    ObjectType,
} from "@destack/object";
import {
    ObjectQuery,
    ObjectRemote,
    type ObjectReplica,
    Observable,
    Subscription,
} from "@destack/object/client";
import { DeviceReplica, type DeviceClient } from "@destack/object/device";
import { Digest, present, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { type ObjectReference, Scope, SyncError } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { MountRoot, renderView } from "../page/mount.ts";
import { Errored, For, Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { createEffect, createSignal, onSettled } from "../solid/reactive.ts";
import { createRoot } from "solid-js";
import {
    type SettingState,
    useClient,
    useInfiniteQuery,
    useObject,
    useQuery,
    useSetting,
    useSync,
} from "./index.ts";
import { ObjectLookup } from "./lookup.ts";
import { QueryState } from "./query.ts";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { deviceSetting, setting } from "@destack/setting/object";
import { openSettingStore, settingReplica } from "@destack/setting/test";
import { openOfflineReplica } from "@destack/object/test";
import { changed, frame, render } from "../test/dom.ts";
import { refusedChange, RETRY, type SyncState } from "./sync.ts";
import {
    type Environment,
    type Scheduler,
    TaskGroup,
    waitAborted,
    yieldToEventLoop,
} from "@destack/environment";
import { ActionRegistry, type ActionResult } from "../page/action.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** Open no other space, as a test page's view opens only its context's scopes. */
function noSpace(scope: string): never {
    throw new TypeError(`a test page opens no '${scope}'`);
}

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** A board with cards. */
const board = defineObject({
    name: "board",
    plural: "boards",
    title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
    access: {
        permissions: { read: none() },
    },
});

/** A card in a space. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update(),
    }),
);

/** A label in a space, of a type the view's replica opens without. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** The space the view opens, with its cards. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The view context the tests mount. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01996ab0-0000-7000-8000-00000000f00c", name: "home" },
    space: SPACE_ID,
    account: "account-01996ab0-0000-7000-8000-000000000002",
    address: "@example",
    view: "cards",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    link: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    root: "/cards",
    universe: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000003"),
});

/** Open a space's cards offline, as a view's page keeps them, predicting every change locally. */
async function openClient(
    environment: Environment,
    remote: ObjectRemote = ObjectRemote.unanswered(),
): Promise<DeviceClient<{ readonly card: typeof card }>> {
    // keep the cards in a local database whose server never answers
    const storage = await TestDatabase.create(DeviceReplica.tables({ card }), {
        environment,
    });
    await DeviceReplica.migrate(storage.database, SPACE_ID, { card });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { card },
        scope: SPACE_ID,
        caller: CONTEXT.user,
        remote,
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    return client;
}

/** List the titles of the space's cards. */
function CardTitles() {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({}));

    return <p>{cards().map((entry) => entry.title)}</p>;
}

/** List the space's cards by title, renaming one through the view's mutations. */
function Cards() {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({ orderBy: { title: "asc" } }));
    const update = objects.card.update;

    return (
        <ul data-status={cards.status()}>
            <For each={cards()}>
                {(entry) => (
                    <li onClick={() => void update({ id: entry.id, title: `${entry.title}!` })}>
                        {entry.title}
                    </li>
                )}
            </For>
        </ul>
    );
}

/** Show the view's sync: its connection and how many changes wait. */
function Status() {
    const sync = useSync();

    return (
        <p>
            {sync.sync().connection.status} {ObjectSync.waiting(sync.sync())}
        </p>
    );
}

/** Describe a failure by its message, refusing values that are not errors. */
function failureMessage(failure: unknown): string {
    if (!(failure instanceof Error)) {
        throw new TypeError("expected an error");
    }

    return failure.message;
}

test("show and rerender rows", async () => {
    // render two predicted cards under a loading boundary
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const created = client.$mutation(async (mutation) => {
        await mutation.collection(card).create({ title: "Apples" });
        await mutation.collection(card).create({ title: "Bread" });
    });
    await created.predicted;
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<p>Loading</p>}>
                    <Cards />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(element, () => element.textContent === "ApplesBread", RENDER_MILLISECONDS);
    const [apples, bread] = element.querySelectorAll("li");

    // show the local rows at once, offline while the server never answers
    expect(element.querySelector("ul")?.dataset["status"]).toBe("offline");

    // rename the first card and keep the second card's element
    if (apples === undefined) {
        throw new TypeError("missing first card");
    }
    apples.click();
    await changed(element, () => element.textContent === "Apples!Bread", RENDER_MILLISECONDS);
    await frame();

    // measure each value the query showed until the frame showing it, by its items
    const rendered = simulation.telemetry.spans
        .filter((span) => span.name === "destack.view.render")
        .map((span) => span.attributes["destack.view.items"]);
    expect([element.querySelectorAll("li")[1], rendered.at(-1)]).toEqual([bread, 2]);
});

/** Show how many changes the homes refused, handing the sync to the test. */
function Synced(properties: { readonly onSync: (sync: SyncState) => void }) {
    const sync = useSync();
    properties.onSync(sync);

    return <p>{sync.sync().push.refusals.length}</p>;
}

test("retry a refused change at once, or once the person returns from confirming it", async () => {
    // show the sync of a client whose home refused a card for a grant the app lacks
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const id = "019f7480-0000-7000-8000-000000000001";
    const data = {
        permission: { packageId: card.package.id, type: card.name, name: "write" },
        scope: SPACE_ID,
        objectId: null,
        grant: "grant-01996ab0-0000-7000-8000-000000000001",
    };
    const denied = ObjectError.of("GRANT_DENIED", "'create' on card is forbidden: outside grant", {
        data,
    });
    const other = ObjectError.of("GRANT_DENIED", "'create' on card is forbidden: outside grant", {
        data: { ...data, objectId: "card-2" },
    });
    client.$sync.set({
        ...client.$sync.value,
        push: {
            waiting: {},
            refusals: [
                { id, calls: [], error: Failure.of(denied), title: t`Create card`, text: "Apples" },
            ],
            failing: null,
        },
    });
    const retried: string[] = [];
    vi.spyOn(client, "$retry").mockImplementation(async (change) => void retried.push(change));
    const answers = [false, true];
    const asked: (readonly [string, string | undefined])[] = [];
    const open = () => {
        // open the page anew in the same tab
        let sync: SyncState | undefined;
        const mount = ViewMount.of({
            context: CONTEXT,
            clients: () => new Map<string, ObjectReplica>([[SPACE_ID, client]]),
            signal: new AbortController().signal,
            open: noSpace,
        });
        const { unmount } = render(
            () => {
                return (
                    <MountRoot
                        mount={{
                            ...mount,
                            consent: ({ reason }, change) => {
                                asked.push([reason, change]);
                                const isLeaving = answers.shift() ?? false;
                                if (isLeaving && change !== undefined) {
                                    tab.storage.session.setItem(RETRY, change);
                                }

                                return isLeaving;
                            },
                        }}
                    >
                        <Loading fallback={null}>
                            <Synced onSync={(followed) => (sync = followed)} />
                        </Loading>
                    </MountRoot>
                );
            },
            { environment: tab },
        );

        return { sync: present(sync, "the view's sync"), unmount };
    };

    // retry with nothing to confirm, then on a page the person leaves to confirm
    const first = open();
    await expect.poll(() => first.sync.sync().push.refusals.length).toBe(1);
    await first.sync.retry(id);
    const staying = [...retried];
    await first.sync.retry(id);
    first.unmount();

    // come back twice, which sends it once
    const second = open();
    await expect.poll(() => retried).toEqual([id, id]);
    second.unmount();
    const third = open();
    await expect.poll(() => third.sync.sync().push.refusals.length).toBe(1);

    // find the change by its refusal, as an action that a home refused does
    const clients = new Map<string, ObjectReplica>([[SPACE_ID, client]]);
    const found = [
        refusedChange(clients, Failure.of(denied)),
        refusedChange(clients, Failure.of(other)),
    ];

    expect({ asked, staying, retried, found }).toEqual({
        found: [id, undefined],
        asked: [
            ["GRANT_DENIED", id],
            ["GRANT_DENIED", id],
        ],
        staying: [id],
        retried: [id, id],
    });
});

/** Ask for the cards whole from an effect's callback, telling each wait. */
function CardsReady(properties: { readonly onWait: (wait: Promise<void>) => void }) {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({}));
    createEffect(
        () => cards().length,
        () => properties.onWait(cards.ready()),
    );

    return <p>{cards().length}</p>;
}

test("wait for a query whole from an effect", async () => {
    // render cards that ask for their query whole from an effect, as the test fails on any warning
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const created = client.$mutation(async (mutation) => {
        await mutation.collection(card).create({ title: "Apples" });
    });
    await created.predicted;
    const waits: Promise<void>[] = [];
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<p>Loading</p>}>
                    <CardsReady onWait={(wait) => void waits.push(wait)} />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );

    // ask once for the local card, the server never answering
    await changed(element, () => element.textContent === "1", RENDER_MILLISECONDS);
    expect(waits.length).toBe(1);
});

test("tell of a refused change", async () => {
    // rename a missing card, which the home refuses
    const { simulation, tab } = testWorld();
    const missing = "card-01996ab0-0000-7000-8000-000000000009";
    const client = await openClient(simulation.environment("view"), {
        ...ObjectRemote.unanswered(),
        push: async (home, push) => {
            // refuse every mutation as the home lacks its card
            const error = Failure.of(
                ObjectError.of("OBJECT_NOT_FOUND", `card '${missing}' not found`),
            );
            const outcomes = push.mutations.map((mutation) => ({
                id: mutation.id,
                outcome: { error },
            }));

            return {
                outcomes,
                queued: [],
                watermark: { scope: home, log: "log", epoch: "epoch", sequence: 1 },
            };
        },
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$push(signal));
    onTestFinished(() => tasks.close());
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const actions = new ActionRegistry();
    const told: Omit<ActionResult, "message">[] = [];
    actions.report(({ message: _message, ...result }) => void told.push(result));
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    const Rename = () => {
        const objects = useClient({ card });
        onSettled(() => {
            void objects.card
                .update({ id: missing, title: "Gone" })
                .predicted.catch(() => undefined);
        });

        return <p>Renamed</p>;
    };
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Rename />, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: CONTEXT,
                clients: () =>
                    new Map<string, ObjectReplica>([
                        [SPACE_ID, client],
                        [CONTEXT.user.id, settings],
                    ]),
                signal: new AbortController().signal,
                open: noSpace,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    await expect.poll(() => told.length).toBe(1);

    // tell of the update by its method, leaving the refusal to its replica's list
    expect([told, reported.map(failureMessage)]).toEqual([
        [
            {
                kind: "failed",
                key: `call-${card.package.id}/card.update`,
                description: ObjectError.reasons.OBJECT_NOT_FOUND.description,
                arguments: {},
            },
        ],
        [],
    ]);
});

test("show the connection and waiting changes", async () => {
    // push a space's changes toward a home that never answers them
    const { simulation, tab } = testWorld();
    const unanswered = ObjectRemote.unanswered();
    const client = await openClient(simulation.environment("view"), {
        ...unanswered,
        push: async (_home, _push, signal) => {
            const aborted = present(signal, "the push's signal");
            await waitAborted(aborted);
            throw aborted.reason;
        },
    });
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const pushing = new AbortController();
    const pushed = client.$push(pushing.signal);
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback="Loading">
                    <Status />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await expect.poll(() => element.textContent).toBe("offline 0");

    // count a change made offline as waiting
    await client.card.create({ title: "Apples" }).predicted;
    await expect.poll(() => element.textContent).toBe("offline 1");
    pushing.abort();
    await expect(pushed).rejects.toBe(pushing.signal.reason);
    expect(element.textContent).toBe("offline 1");
});

test("follow a changing filter", async () => {
    // follow the cards with one title under a loading boundary
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    await client.card.create({ title: "Apples" }).predicted;
    await client.card.create({ title: "Bread" }).predicted;
    const [title, setTitle] = createSignal("Apples");
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => {
                const objects = useClient({ card });
                const cards = useQuery(() => objects.card.findMany({ where: { title: title() } }));

                return (
                    <Loading fallback={<p>Loading</p>}>
                        <p>
                            {cards()
                                .map((entry) => entry.title)
                                .join()}
                        </p>
                    </Loading>
                );
            },
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    const shown: string[] = [];
    const settle = async (expected: string) => {
        await changed(
            element,
            () => {
                shown.push(element.textContent);

                return element.textContent === expected;
            },
            RENDER_MILLISECONDS,
        );
    };
    await settle("Apples");

    // filter by another title, showing the last rows until the next read
    shown.length = 0;
    setTitle("Bread");
    await settle("Bread");
    expect([...new Set(shown)]).toEqual(["Apples", "Bread"]);
});

test("read more of a long list, and start over for another", async () => {
    // serve 120 titles, 60 of them apples, as many as a query asks for
    const { tab } = testWorld();
    const titles = Array.from({ length: 120 }, (_title, index) =>
        index % 2 === 0 ? `Apple ${index}` : `Bread ${index}`,
    );
    const connection = new Observable(ObjectConnectionState.online);
    const listOf = (kind: string, limit: number) =>
        ObjectQuery.of(card, { where: { title: { like: `${kind}%` } }, limit }, connection, () =>
            Subscription.from<readonly string[]>({
                ready: Promise.resolve(),
                read: async () => [],
                latest: () => undefined,
                async *watch(signal) {
                    const value = titles.filter((title) => title.startsWith(kind)).slice(0, limit);
                    const position = { log: "cards", epoch: "0", sequence: 0 };

                    // answer later, as a server does
                    await yieldToEventLoop();
                    yield { value, position, isComplete: true };
                    await waitAborted(signal);
                },
                close: async () => {},
            }),
        );

    // list them, with a button that reads more
    const [kind, setKind] = createSignal("");
    const Listed = () => {
        const cards = useInfiniteQuery((limit) => listOf(kind(), limit));

        return (
            <button type="button" onClick={() => cards.fetchNext()}>
                {`${cards().length} ${cards.hasNext() ? "more" : "all"}`}
            </button>
        );
    };
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: noSpace,
    });
    const { container } = render(
        () => (
            <MountRoot mount={mount}>
                <Loading fallback={undefined}>
                    <Listed />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    const shown: string[] = [];
    const settle = async (text: string) => {
        await changed(
            container,
            () => {
                shown.push(container.textContent);

                return container.textContent === text;
            },
            RENDER_MILLISECONDS,
        );
    };
    const more = () => container.querySelector("button")?.click();
    await settle("50 more");
    shown.length = 0;

    // read the rest in two steps, the second asking for more than there are
    more();
    await settle("100 more");
    more();
    await settle("120 all");

    // list the apples from their first
    setKind("Apple");
    await settle("50 more");
    more();
    await settle("60 all");

    // expect no other state between, such as an end before the last row
    expect(shown.filter((text, index) => text !== shown[index - 1])).toEqual([
        "50 more",
        "100 more",
        "120 all",
        "50 more",
        "60 all",
    ]);
});

test("stop following a replica's connection once its component goes", async () => {
    // count the follows of the connection
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    await client.card.create({ title: "Apples" }).predicted;
    const { connection } = client.$source;
    const watch = connection.watch.bind(connection);
    let following = 0;
    vi.spyOn(connection, "watch").mockImplementation(async function* (signal) {
        following += 1;
        try {
            yield* watch(signal);
        } finally {
            following -= 1;
        }
    });

    // show the cards of a component that goes later
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map<string, ObjectReplica>([[SPACE_ID, client]]),
        signal: new AbortController().signal,
        open: noSpace,
    });
    const [isShown, setShown] = createSignal(true);
    const { container } = render(
        () => (
            <MountRoot mount={mount}>
                <Loading fallback={undefined}>
                    <Show when={isShown()}>
                        <CardTitles />
                    </Show>
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    await changed(container, () => container.textContent === "Apples", RENDER_MILLISECONDS);
    expect(following).toBe(1);

    // expect no follow without the component
    setShown(false);
    await expect.poll(() => following).toBe(0);
});

/** Describe the query of cards a subscription follows. */
function queryOf<Value>(live: Subscription<Value>): ObjectQuery<Value, Value> {
    return ObjectQuery.of(card, {}, new Observable(ObjectConnectionState.online), () => live);
}

test("stop a follow between values", async () => {
    // follow the cards and take one value
    const { simulation } = testWorld();
    const environment = simulation.environment("view");
    const client = await openClient(environment);
    await client.card.create({ title: "Apples" }).predicted;
    const stopping = new AbortController();
    const live = client.card.findMany({}).subscribe();
    const state = QueryState.of(queryOf(live), live, live.ready, stopping.signal);
    const errors: unknown[] = [];
    const first = await new Promise<readonly unknown[]>((resolve) => {
        state.subscribe({ next: resolve, error: (error) => void errors.push(error) });
    });

    // stop the reader
    stopping.abort(new DOMException("the reader stopped", "AbortError"));
    await yieldToEventLoop();

    // expect the follow to end without a failure
    expect([first.length, errors]).toEqual([1, []]);
});

test("show an incomplete empty list", async () => {
    // follow a query that sees no rows yet, then the rows, then none once complete
    const values = [[], ["Apples"], []];
    const { promise: shown, resolve: show } = Promise.withResolvers<void>();
    const { promise: completed, resolve: complete } = Promise.withResolvers<void>();
    const live = Subscription.from<readonly string[]>({
        ready: completed,
        read: async () => [],
        latest: () => undefined,
        async *watch(signal) {
            for (const [sequence, value] of values.entries()) {
                const position = { log: "cards", epoch: "0", sequence };
                yield { value, position, isComplete: sequence === 2 };
                await (sequence === 0 ? shown : completed);
            }
            await waitAborted(signal);
        },
        close: async () => {},
    });
    const offline = new Promise<never>(() => {});
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const state = QueryState.of(queryOf(live), live, offline, stopping.signal);
    let latest: readonly string[] | undefined;
    const errors: unknown[] = [];
    state.subscribe({
        next: (value) => (latest = value),
        error: (error) => void errors.push(error),
    });

    // read the value and status before the rows, after them, then once complete
    const read = () => ({ value: latest, status: state.readiness().status });
    await yieldToEventLoop();
    const before = read();
    show();
    await yieldToEventLoop();
    const rows = read();
    complete();
    await yieldToEventLoop();
    const whole = read();

    // expect the pending empty list, then the rows, then the complete empty list
    expect({ before, rows, whole, errors }).toEqual({
        before: { value: [], status: "pending" },
        rows: { value: ["Apples"], status: "pending" },
        whole: { value: [], status: "complete" },
        errors: [],
    });
});

test("reuse each row when another comes before it", async () => {
    // follow two rows, then read them anew after a third
    const values = [
        [
            { id: "1", title: "Apples" },
            { id: "2", title: "Bread" },
        ],
        [
            { id: "3", title: "Cheese" },
            { id: "1", title: "Apples" },
            { id: "2", title: "Bread" },
        ],
    ];
    const live = Subscription.from<(typeof values)[number]>({
        ready: Promise.resolve(),
        read: async () => [],
        latest: () => undefined,
        async *watch(signal) {
            for (const [sequence, value] of values.entries()) {
                yield {
                    value,
                    position: { log: "cards", epoch: "0", sequence },
                    isComplete: true,
                };
            }
            await waitAborted(signal);
        },
        close: async () => {},
    });
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const state = QueryState.of(queryOf(live), live, new Promise(() => {}), stopping.signal);
    const shown: (typeof values)[number][] = [];
    state.subscribe({ next: (value) => void shown.push(value), error: reportError });
    await yieldToEventLoop();

    // expect the first rows' objects after the new row
    const [before = [], after = []] = shown;
    expect(shown).toEqual(values);
    expect(after.map((row) => before.indexOf(row))).toEqual([-1, 0, 1]);
});

test("show rows beside a failure", async () => {
    // follow a query without rows and one with rows, neither whole
    const refused = Promise.withResolvers<void>();
    const failures: unknown[] = [];
    const shown: (readonly string[])[] = [];
    const states: QueryState<readonly string[]>[] = [];
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    for (const value of [[], ["Apples"]]) {
        const live = Subscription.from<readonly string[]>({
            ready: refused.promise,
            read: async () => value,
            latest: () => undefined,
            async *watch(signal) {
                const position = { log: "cards", epoch: "0", sequence: 0 };
                yield { value, position, isComplete: false };
                await waitAborted(signal);
            },
            close: async () => {},
        });
        const state = QueryState.of(queryOf(live), live, new Promise(() => {}), stopping.signal);
        state.subscribe({
            next: (rows) => void shown.push(rows),
            error: (error) => void failures.push([value, error]),
        });
        states.push(state);
    }

    // refuse both
    await yieldToEventLoop();
    const failure = new TypeError("the replica is gone");
    refused.reject(failure);
    await yieldToEventLoop();

    // expect both to show their rows and to have failed
    expect({ shown, failures, readiness: states.map((state) => state.readiness()) }).toEqual({
        shown: [[], ["Apples"]],
        failures: [],
        readiness: [
            { status: "failed", failure },
            { status: "failed", failure },
        ],
    });
});

test("leave the last rows of an ended follow", async () => {
    // end a follow without a value, one with incomplete rows and one with complete rows
    const follows = [[], [{ isComplete: false }], [{ isComplete: true }]];
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const failures: string[] = [];
    const ended = follows.map((snapshots) => {
        const live = Subscription.from<readonly string[]>({
            ready: snapshots.some((each) => each.isComplete)
                ? Promise.resolve()
                : new Promise(() => {}),
            read: async () => [],
            latest: () => undefined,
            async *watch() {
                const position = { log: "cards", epoch: "0", sequence: 0 };
                for (const { isComplete } of snapshots) {
                    yield { value: ["Apples"], position, isComplete };
                }
            },
            close: async () => {},
        });
        const state = QueryState.of(queryOf(live), live, new Promise(() => {}), stopping.signal);
        const shown: (readonly string[])[] = [];
        state.subscribe({
            next: (rows) => void shown.push(rows),
            error: (error) => void failures.push(String(error)),
        });

        return { state, shown };
    });
    await yieldToEventLoop();

    // expect a failure without rows, a failed status beside incomplete ones, and complete ones whole
    expect({
        failures,
        ended: ended.map(({ state, shown }) => [state.readiness().status, shown]),
    }).toEqual({
        failures: ["FamilyError: query of 'card' is unavailable: its follow ended"],
        ended: [
            ["failed", []],
            ["failed", [["Apples"]]],
            ["complete", [["Apples"]]],
        ],
    });
});

test("end a query quietly once its scope stops opening", async () => {
    // follow cards of a scope that opens only when aborted
    const { simulation, tab } = testWorld();
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    const element = document.createElement("main");
    const unmount = renderView(
        () => {
            const objects = useClient({ card });
            const cards = useQuery(() => objects.card.findMany({}));

            return (
                <Loading fallback={<p>Loading</p>}>
                    <p>{cards().length}</p>
                </Loading>
            );
        },
        element,
        {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: CONTEXT,
                clients: () => new Map([[CONTEXT.user.id, settings]]),
                signal: new AbortController().signal,
                open: async (_scope, signal) => {
                    await waitAborted(signal);
                    throw new DOMException("signal is aborted without reason", "AbortError");
                },
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        },
    );
    await changed(element, () => element.textContent === "Loading", RENDER_MILLISECONDS);

    // unmount while the scope opens: the open aborts, and the query ends without a failure
    const shown = element.textContent;
    unmount();
    await yieldToEventLoop();
    expect([shown, reported]).toEqual(["Loading", []]);
});

test("follow objects by reference", async () => {
    // refer to two cards and one that does not exist, read in one query
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const apples = await client.card.create({ title: "Apples" }).predicted;
    const bread = await client.card.create({ title: "Bread" }).predicted;
    const references = [apples.id, bread.id, "card-01996ab0-0000-7000-8000-00000000000f"].map(
        (id) => ({ ...card.typeReference, scope: SPACE_ID, id }),
    );
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <For each={references}>{(reference) => <Referenced reference={reference} />}</For>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(
        element,
        () => element.textContent === "Apples;Bread;missing;",
        RENDER_MILLISECONDS,
    );

    // follow a rename live
    await client.card.update({ id: apples.id, title: "Pears" }).predicted;
    await changed(
        element,
        () => element.textContent === "Pears;Bread;missing;",
        RENDER_MILLISECONDS,
    );
});

test("follow an object of a type the replica opens without", async () => {
    // make a store with the tables of cards and labels
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ card, label }), {
        environment,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, SPACE_ID, { card, label });

    // keep a label through a replica of both types
    const writer = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { card, label },
        scope: SPACE_ID,
        caller: CONTEXT.user,
        remote: ObjectRemote.unanswered(),
    });
    const urgent = await writer.label.create({ title: "Urgent" }).predicted;
    await writer.$close();

    // open the view's replica with cards alone, its home describing labels
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { card },
        scope: SPACE_ID,
        caller: CONTEXT.user,
        remote: {
            ...ObjectRemote.unanswered(),
            // NOTE #Suspicious: walking ObjectType.referenced from account misses organization
            types: async () => described([label, user, organization]),
        },
    });
    onTestFinished(() => client.$close());

    // open the person's settings
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        environment,
    );

    // show the label by reference, declaring its type first
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<span>waiting;</span>}>
                    <Referenced
                        reference={{ ...label.typeReference, scope: SPACE_ID, id: urgent.id }}
                    />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(element, () => element.textContent === "Urgent;", RENDER_MILLISECONDS);
});

test("show an object its only reader waits for", async () => {
    // refer to one card that no other reader holds, inside a boundary that waits for it
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const apples = await client.card.create({ title: "Apples" }).predicted;
    const reference = { ...card.typeReference, scope: SPACE_ID, id: apples.id };
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<span>waiting;</span>}>
                    <Referenced reference={reference} />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );

    // show it once read, as its hold settles once per flush
    await changed(element, () => element.textContent === "Apples;", RENDER_MILLISECONDS);
});

test("switch to an object whose reader holds another of its group", async () => {
    // show a card, then switch to one whose reader reads a third card of the same group
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const apples = await client.card.create({ title: "Apples" }).predicted;
    const bread = await client.card.create({ title: "Bread" }).predicted;
    const cheese = await client.card.create({ title: "Cheese" }).predicted;
    const [outer, setOuter] = createSignal(cardOf(apples.id), { ownedWrite: true });
    const Outer = () => {
        const found = useObject(outer);

        return (
            <Show when={found()}>
                {(object) => (
                    <>
                        <span>{schema.string().parse(object().row["title"])};</span>
                        <Show when={object().row.id === bread.id ? object() : undefined} keyed>
                            {(read) => (
                                <Loading fallback={<span>waiting;</span>}>
                                    <Referenced
                                        reference={{
                                            ...cardOf(cheese.id),
                                            scope: read.row.scope,
                                        }}
                                    />
                                </Loading>
                            )}
                        </Show>
                    </>
                )}
            </Show>
        );
    };
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<span>waiting;</span>}>
                    <Outer />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(element, () => element.textContent === "Apples;", RENDER_MILLISECONDS);

    // show the second card and the third its reader reads
    setOuter(cardOf(bread.id));
    await changed(element, () => element.textContent === "Bread;Cheese;", RENDER_MILLISECONDS);
});

test("keep shown objects while another of their group joins later", async () => {
    // show one card, waiting for it once
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const apples = await client.card.create({ title: "Apples" }).predicted;
    const bread = await client.card.create({ title: "Bread" }).predicted;
    const [references, setReferences] = createSignal([cardOf(apples.id)], { ownedWrite: true });
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<span>waiting;</span>}>
                    <For each={references()}>
                        {(reference) => <Referenced reference={reference} />}
                    </For>
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(element, () => element.textContent === "Apples;", RENDER_MILLISECONDS);

    // add the second card, the first shown throughout
    const shown: string[] = [];
    const observer = new MutationObserver(() => shown.push(element.textContent));
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    setReferences([cardOf(apples.id), cardOf(bread.id)]);
    await changed(element, () => element.textContent === "Apples;Bread;", RENDER_MILLISECONDS);
    observer.disconnect();
    expect(shown.filter((text) => !text.startsWith("Apples;"))).toEqual([]);
});

test("show present objects while a missing sibling is still pending", async () => {
    // keep the space's remote stream online without completing sync
    const { simulation, tab } = testWorld();
    const unanswered = ObjectRemote.unanswered();
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    const client = await openClient(simulation.environment("view"), {
        ...unanswered,
        connection,
        request: async () => {},
    });
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const apples = await client.card.create({ title: "Apples" }).predicted;
    const missing = "card-01996ab0-0000-7000-8000-000000009999";

    // read a local card and a missing sibling in the same batched lookup
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <>
                    <Loading fallback={<span>waiting-present;</span>}>
                        <Referenced reference={cardOf(apples.id)} />
                    </Loading>
                    <Loading fallback={<span>waiting-missing;</span>}>
                        <Referenced reference={cardOf(missing)} />
                    </Loading>
                </>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );

    // expect the present card immediately while the missing sibling stays pending
    await changed(
        element,
        () => element.textContent === "Apples;waiting-missing;",
        RENDER_MILLISECONDS,
    );

    // settle the missing sibling once the remote goes offline
    connection.set(unanswered.connection.value);
    await changed(element, () => element.textContent === "Apples;missing;", RENDER_MILLISECONDS);
});

/** Describe types and every type they reach, as a home answers for the types it serves. */
function described(types: readonly ObjectType[]): ObjectDescription[] {
    return [...types, ...ObjectType.dependencies(types)].map((each) => ObjectDescription.of(each));
}

/** Show a referenced card's title, else that it is missing. */
function Referenced(properties: { readonly reference: ObjectReference }) {
    const found = useObject(() => properties.reference);
    const shown = () => {
        const object = found();

        return object === undefined ? "missing" : schema.string().parse(object.row["title"]);
    };

    return <span>{shown()};</span>;
}

test("open and close a space", async () => {
    // keep a card in a space the view's context does not open, and open it on request
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    await client.$mutation(async (mutation) => {
        await mutation.collection(card).create({ title: "Apples" });
    }).predicted;
    const asked: string[] = [];
    let closing: AbortSignal | undefined;
    const open = async (scope: string, signal: AbortSignal) => {
        asked.push(scope);
        closing = signal;

        return client;
    };

    // list the space's cards by its identifier
    const Opened = () => {
        const objects = useClient({ card }, { scope: () => SPACE_ID });
        const cards = useQuery(() => objects.card.findMany({ orderBy: { title: "asc" } }));

        return <For each={cards()}>{(entry) => <li>{entry.title}</li>}</For>;
    };
    const element = document.createElement("main");
    const unmount = renderView(
        () => (
            <Loading fallback={<p>Loading</p>}>
                <Opened />
            </Loading>
        ),
        element,
        {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: CONTEXT,
                clients: () => new Map([[CONTEXT.user.id, settings]]),
                signal: new AbortController().signal,
                open,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        },
    );
    await changed(element, () => element.textContent === "Apples", RENDER_MILLISECONDS);
    unmount();

    // open the space once, and stop it with the component
    expect({ asked, isClosed: closing?.aborted }).toEqual({ asked: [SPACE_ID], isClosed: true });
});

test("keep an opened space as the page's tabs arrive", async () => {
    // open a space before the page's tabs arrive
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    await client.$mutation(async (mutation) => {
        await mutation.collection(card).create({ title: "Apples" });
    }).predicted;
    const [clients, setClients] = createSignal<ReadonlyMap<string, ObjectReplica>>(
        new Map([[CONTEXT.user.id, settings]]),
    );
    const closings: AbortSignal[] = [];
    const open = async (_scope: string, signal: AbortSignal) => {
        closings.push(signal);

        return client;
    };

    // list the space's cards
    const Opened = () => {
        const objects = useClient({ card }, { scope: () => SPACE_ID });
        const cards = useQuery(() => objects.card.findMany({ orderBy: { title: "asc" } }));

        return <For each={cards()}>{(entry) => <li>{entry.title}</li>}</For>;
    };
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Loading fallback={<p>Loading</p>}>
                    <Opened />
                </Loading>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients,
                    signal: new AbortController().signal,
                    open,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await changed(element, () => element.textContent === "Apples", RENDER_MILLISECONDS);

    // keep the opened space and its rows once the tabs arrive with the same scope
    setClients(
        new Map<string, ObjectReplica>([
            [SPACE_ID, client],
            [CONTEXT.user.id, settings],
        ]),
    );
    await frame();
    expect({
        text: element.textContent,
        opens: closings.length,
        isClosed: closings.some((signal) => signal.aborted),
    }).toEqual({ text: "Apples", opens: 1, isClosed: false });
});

test("fail types the home does not describe", async () => {
    // render a query of boards, whose type the scope's home does not describe
    const { simulation, tab } = testWorld();
    const client = await openClient(
        simulation.environment("view"),
        ObjectRemote.local(() =>
            ObjectError.of("TYPE_NOT_FOUND", "object type board of 'boards' not found"),
        ),
    );
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Errored fallback={(error) => <p>{failureMessage(error())}</p>}>
                    {(() => {
                        const objects = useClient({ board });
                        const boards = useQuery(() => objects.board.findMany());

                        return <p>{boards().length} boards</p>;
                    })()}
                </Errored>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await expect.poll(() => element.textContent).toBe("object type board of 'boards' not found");
});

test("fail a query its home refuses for good", async () => {
    // render the cards over a home that refuses the board's follower
    const { simulation, tab } = testWorld();
    const client = await openClient(
        simulation.environment("view"),
        ObjectRemote.local(() =>
            ObjectError.of(
                "CHAIN_REPLICAS_DENIED",
                "scope 'board' is forbidden: ada cannot follow it",
            ),
        ),
    );
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Errored fallback={(error) => <p>{failureMessage(error())}</p>}>
                    <Cards />
                </Errored>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );
    await expect
        .poll(() => element.textContent)
        .toBe("scope 'board' is forbidden: ada cannot follow it");
});

/** The group of the editor setting. */
const editorGroup = defineSettingGroup({
    name: "editor",
    title: t`Editor`,
});

/** An editor mode the person sets, which a space may override. */
const editor = defineSetting({
    name: "editor.mode",
    group: editorGroup,
    title: t`Editor mode`,
    description: t`Keyboard behavior in the editor.`,
    schema: schema.enum(["standard", "vim"]),
    default: "standard",
    scope: "user",
    overrides: ["space"],
});

/** The editor mode's schema. */
type EditorMode = typeof editor.definition.schema;

/** The device the settings page runs on. */
const DEVICE_ID = schema.identifier("device").parse("device-01996ab0-0000-7000-8000-000000000004");

/** Show the person's editor mode and where it applies, passing out the setting's state. */
function EditorState(properties: { readonly onState: (state: SettingState<EditorMode>) => void }) {
    const state = useSetting(editor);
    const [mode, , target] = state;
    properties.onState(state);

    return <p>{`${mode()} ${target.current()}`}</p>;
}

test("show a setting's value and move it", async () => {
    // follow the person's settings from the person's home
    const { simulation, tab } = testWorld();
    await using served = await openSettingStore({
        settings: [editor],
        scope: CONTEXT.user,
        simulation,
    });
    const client = await served.replicate(
        { setting, deviceSetting },
        { scope: CONTEXT.user.id, caller: CONTEXT.user },
    );

    // show the default
    const element = document.createElement("main");
    let state: SettingState<EditorMode> | undefined;
    onTestFinished(
        renderView(() => <EditorState onState={(each) => (state = each)} />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    ...CONTEXT,
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    installation: {
                        ...CONTEXT.installation,
                        id: "installation-01996ab0-0000-7000-8000-000000000006",
                    },
                }),
                clients: () => new Map([[CONTEXT.user.id, client]]),
                signal: new AbortController().signal,
                open: noSpace,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    await changed(element, () => element.textContent === "standard default", RENDER_MILLISECONDS);

    // set vim everywhere, offered everywhere and in the space
    const [, set, target] = present(state, "the editor mode's state");
    await set("vim").predicted;
    await changed(element, () => element.textContent === "vim everywhere", RENDER_MILLISECONDS);
    expect(target.options).toEqual(["everywhere", "space"]);

    // move the value to the space, then back everywhere
    await target.move("space");
    await changed(element, () => element.textContent === "vim space", RENDER_MILLISECONDS);
    await target.move("everywhere");
    await changed(element, () => element.textContent === "vim everywhere", RENDER_MILLISECONDS);
});

/** The sections a person folds in each app. */
const folds = defineSetting({
    name: "editor.folds",
    group: editorGroup,
    title: t`Folds`,
    schema: schema.string(),
    default: "none",
    scope: "user",
    overrides: ["installation"],
    place: "installation",
});

/** Show the person's editor mode and folds, setting both on a press. */
function ModeAndFolds() {
    const [mode, setMode] = useSetting(editor);
    const [folded, setFolded, target] = useSetting(folds);
    const store = async () => {
        await setMode("vim").predicted;
        await setFolded("notes").predicted;
    };

    return (
        <button type="button" onClick={() => void store()}>
            {`${mode()} ${folded()} ${target.options.length}`}
        </button>
    );
}

test("store a setting with a place for the app of the page", async () => {
    // follow the person's settings from the person's home
    const { simulation, tab } = testWorld();
    await using served = await openSettingStore({
        settings: [editor, folds],
        scope: CONTEXT.user,
        simulation,
    });
    const client = await served.replicate(
        { setting, deviceSetting },
        { scope: CONTEXT.user.id, caller: CONTEXT.user },
    );

    // render Home, and an app mounted in its page
    const show = (installation: string) => {
        const element = document.createElement("main");
        const dispose = renderView(() => <ModeAndFolds />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    ...CONTEXT,
                    installation: { ...CONTEXT.installation, id: installation },
                }),
                clients: () => new Map([[CONTEXT.user.id, client]]),
                signal: new AbortController().signal,
                open: noSpace,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        });
        onTestFinished(dispose);

        return element;
    };
    const home = show("installation-01996ab0-0000-7000-8000-000000000006");
    const app = show("installation-01996ab0-0000-7000-8000-000000000007");
    await changed(home, () => home.textContent === "standard none 0", RENDER_MILLISECONDS);
    await changed(app, () => app.textContent === "standard none 0", RENDER_MILLISECONDS);

    // store both settings in the app, whose folds stay its own
    present(app.querySelector("button"), "the app's button").click();
    await changed(app, () => app.textContent === "vim notes 0", RENDER_MILLISECONDS);
    await changed(home, () => home.textContent === "vim none 0", RENDER_MILLISECONDS);
});

/** A device's zoom, stored on the device. */
const zoom = defineSetting({
    name: "device.zoom",
    group: editorGroup,
    title: t`Zoom`,
    description: t`The device's zoom.`,
    schema: schema.number(),
    default: 1,
    scope: "device",
});

test("refuse a device setting on a page without a device", async () => {
    // render a device setting on a page without one
    const { simulation, tab } = testWorld();
    const client = await openClient(simulation.environment("view"));
    const settings = await openOfflineReplica(
        CONTEXT.user,
        { ...settingReplica, objects: {} },
        simulation.environment("view"),
    );
    const element = document.createElement("main");
    onTestFinished(
        renderView(
            () => (
                <Errored fallback={(error) => <p>{failureMessage(error())}</p>}>
                    {(() => {
                        useSetting(zoom);

                        return <p>Zoom</p>;
                    })()}
                </Errored>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions: new ActionRegistry(),
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: ViewMount.of({
                    context: CONTEXT,
                    clients: () =>
                        new Map<string, ObjectReplica>([
                            [SPACE_ID, client],
                            [CONTEXT.user.id, settings],
                        ]),
                    signal: new AbortController().signal,
                    open: noSpace,
                }),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: tab,
            },
        ),
    );

    // show the refusal once the person's theme resolves
    const refusal = "setting 'device.zoom' is invalid: the page has no device";
    await changed(element, () => element.textContent === refusal, RENDER_MILLISECONDS);
    expect(element.textContent).toBe(refusal);
});

/** Show the device's zoom and where it applies, setting it on a press. */
function Zoom() {
    const [value, set, target] = useSetting(zoom);

    return (
        <button type="button" onClick={() => void set(2)}>
            {`${value()} ${target.current()} ${target.options.join(",")}`}
        </button>
    );
}

test("show and set a device's own setting", async () => {
    // follow the device's settings from the person's home
    const { simulation, tab } = testWorld();
    await using served = await openSettingStore({
        settings: [zoom],
        scope: CONTEXT.user,
        simulation,
    });
    const client = await served.replicate(
        { setting, deviceSetting },
        { scope: CONTEXT.user.id, caller: CONTEXT.user, device: DEVICE_ID },
    );

    // show the default on the device's page
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Zoom />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: { ...CONTEXT, device: DEVICE_ID },
                clients: () => new Map([[CONTEXT.user.id, client]]),
                signal: new AbortController().signal,
                open: noSpace,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    await changed(element, () => element.textContent === "1 default device", RENDER_MILLISECONDS);

    // set it on the device
    element.querySelector("button")?.click();
    await changed(element, () => element.textContent === "2 device device", RENDER_MILLISECONDS);
});

/** Reference a card of the space by its id. */
function cardOf(id: string): ObjectReference {
    return { ...card.typeReference, scope: SPACE_ID, id };
}

test("count a lookup until its first answer", async () => {
    // follow cards of a space whose replica opens late, counting the work under way
    const environment = testWorld().simulation.environment("view");
    const client = await openClient(environment, ObjectRemote.unanswered());
    const pears = await client.card.create({ title: "Pears" }).predicted;
    const plums = await client.card.create({ title: "Plums" }).predicted;
    let opening = Promise.withResolvers<typeof client>();
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: async () => await opening.promise,
    });
    const working = new Set<symbol>();
    let begun = 0;
    const scheduler: Scheduler = {
        yield: async () => environment.scheduler.yield(),
        run: async (start, options) => environment.scheduler.run(start, options),
        waitUntil: async (settled, options) => environment.scheduler.waitUntil(settled, options),
        block: (settled, describe) => environment.scheduler.block(settled, describe),
        task: async (start) => {
            const work = Symbol("task");
            working.add(work);
            begun += 1;
            try {
                return await environment.scheduler.task(start);
            } finally {
                working.delete(work);
            }
        },
    };
    const { lookup, dispose } = createRoot((stop) => ({
        lookup: new ObjectLookup(mount, scheduler),
        dispose: stop,
    }));
    onTestFinished(dispose);

    // follow a card, still under way while its space opens
    const follow = (id: string) =>
        createRoot(() => lookup.follow(card.reference(SPACE_ID, id))).settled(mount.signal);
    const first = follow(pears.id);
    await environment.scheduler.yield();
    expect(working.size).toBe(1);

    // finish with its answer
    opening.resolve(client);
    expect((await first)?.row.id).toBe(pears.id);
    expect(working.size).toBe(0);

    // count another card that joins later until its own answer
    opening = Promise.withResolvers();
    const second = follow(plums.id);
    await environment.scheduler.yield();
    expect(working.size).toBe(1);
    opening.resolve(client);
    expect((await second)?.row.id).toBe(plums.id);
    expect(working.size).toBe(0);

    // count the opening and the first answer of each query
    expect(begun).toBe(4);
});

test("answer an object from the device", async () => {
    // keep a card on a device whose home does not answer
    const environment = testWorld().simulation.environment("view");
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const client = await openClient(environment, { ...ObjectRemote.unanswered(), connection });
    const known = await client.card.create({ title: "Apples" }).predicted;
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map([[SPACE_ID, client]]),
        signal: new AbortController().signal,
        open: async (scope) => noSpace(scope),
    });

    // follow it and one the device lacks
    const missing = "card-01996ab0-0000-7000-8000-00000000f0ff";
    const read = createRoot((dispose) => {
        onTestFinished(dispose);
        const lookup = new ObjectLookup(mount, environment.scheduler);
        const follows = [known.id, missing].map((id) =>
            lookup.follow(card.reference(SPACE_ID, id)),
        );

        return () =>
            follows.map(({ answer }) => {
                const { object, ...states } = answer();

                return { id: object?.row.id, ...states };
            });
    });
    const online = { isComplete: false, isOffline: false };
    await expect.poll(read).toEqual([
        { id: known.id, ...online, isSettled: true },
        { id: undefined, ...online, isSettled: false },
    ]);

    // settle the missing one once its home is offline
    const outage = SyncError.of(
        "CONNECTION_UNAVAILABLE",
        "connection 'space' is unavailable: the network is down",
    );
    connection.set(ObjectConnectionState.offline(outage));
    const offline = { isComplete: true, isOffline: true, isSettled: true };
    await expect.poll(read).toEqual([
        { id: known.id, ...offline },
        { id: undefined, ...offline },
    ]);
});
