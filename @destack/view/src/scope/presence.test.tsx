import { destackTheme } from "@destack/theme/declare";
import { principal } from "@destack/access";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { IconSpriteDocument } from "@destack/view";
import { TestDatabase } from "@destack/db/test";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { ObjectConnectionState } from "@destack/object";
import { Observable, type ObjectRemote, type Push } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, type JsonObject, present } from "@destack/schema";
import { waitAborted } from "@destack/environment";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionRegistry, type ActionResult, ViewMount } from "@destack/view";
import { ViewContext } from "@destack/view/declare";
import { renderView, testWorld } from "@destack/view/test";
import { openOfflineReplica } from "@destack/object/test";
import { settingReplica } from "@destack/setting/test";
import type { ObjectReplica } from "@destack/object/client";
import { CallError, presence } from "@destack/object";
import { Failure } from "@destack/error";
import { useRoutePresence } from "./presence.ts";

/** The space the article lives in. */
const SPACE = "space-01996ab0-0000-7000-8000-000000000005";

/** The person on the article. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** The article the person is on. */
const ARTICLE = {
    packageId: presence.package.id,
    type: "article",
    scope: SPACE,
    id: "article-1",
};

/** Refuse a call a test page cannot make. */
function refuse(target: string): never {
    throw new TypeError(`the test page reaches no '${target}'`);
}

/** Wait for nothing, as a server that never answers. */
function never(): Promise<never> {
    return new Promise<never>(() => {});
}

/** Answer each push as a server does, recording each call by its method and input. */
function recording(
    calls: [string, JsonObject][],
    connection: Observable<ObjectConnectionState>,
): ObjectRemote {
    let sequence = 0;

    return {
        connection,
        stream: (_subscription, signal) => ({
            [Symbol.asyncIterator]: () => ({
                next: async () => {
                    // end once stopped
                    await waitAborted(signal);

                    return { done: true, value: undefined };
                },
            }),
        }),
        request: never,
        apply: never,
        call: never,
        broadcast: never,
        reconnect: never,
        describe: never,
        caller: async (_scope, signal) => {
            // answer nothing until the client closes
            const closing = signal ?? new AbortController().signal;
            await waitAborted(closing);
            throw closing.reason;
        },
        declarations: never,
        types: never,
        search: never,
        push: async (home: string, push: Push) => {
            // record each call, answering a presence under one id
            sequence += 1;
            const outcomes = push.mutations.map((mutation) => {
                for (const call of mutation.calls) {
                    calls.push([call.method, call.input]);
                }

                return {
                    id: mutation.id,
                    outcome: mutation.calls.some((call) => call.method === "delete")
                        ? { error: Failure.of(CallError.http("NOT_FOUND", { message: "gone" })) }
                        : { value: mutation.calls.map(() => ({ id: "presence-1" })) },
                };
            });

            return {
                outcomes,
                queued: [],
                watermark: { scope: home, log: "log", epoch: "epoch", sequence },
            };
        },
    };
}

test("show and leave a presence, telling the person of no refusal", async () => {
    // open the space's presences against a server recording each call
    const { simulation, tab } = testWorld();
    const calls: [string, JsonObject][] = [];
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const storage = await TestDatabase.create(DeviceReplica.tables({ presence }), {
        environment: simulation.environment("view"),
    });
    await DeviceReplica.migrate(storage.database, SPACE, { presence });
    const client = await DeviceReplica.open({
        environment: simulation.environment("view"),
        database: storage.database,
        objects: { presence },
        scope: SPACE,
        caller: USER,
        remote: recording(calls, connection),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // open the person's settings, which their page reads its style from
    const settings = await openOfflineReplica(USER, { ...settingReplica, objects: {} }, tab);

    // be on the article while viewing it
    const told: ActionResult[] = [];
    const actions = new ActionRegistry();
    actions.report((result) => void told.push(result));
    const tracking = new AbortController();
    actions.track(tracking.signal);
    const element = document.createElement("main");
    document.body.append(element);
    onTestFinished(() => {
        tracking.abort();
        element.remove();
    });
    const stop = renderView(
        () => {
            useRoutePresence(
                () => [ARTICLE],
                () => element,
            );

            return <input />;
        },
        element,
        {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: {
                        id: "installation-01996ab0-0000-7000-8000-000000000006",
                        name: "articles",
                    },
                    space: SPACE,
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: "articles",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root: "/articles",
                    universe: "https://destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: USER,
                }),
                clients: () =>
                    new Map<string, ObjectReplica>([
                        [SPACE, client],
                        [USER.id, settings],
                    ]),
                signal: new AbortController().signal,
                open: refuse,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        },
    );
    const parent = { packageId: ARTICLE.packageId, type: "article", id: "article-1" };
    const party = client.$party;
    await expect.poll(() => calls.length).toBe(1);

    // edit, then type, within one interval, sending only the latest after it
    const field = present(element.querySelector("input"), "the field");
    field.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    await simulation.jump(tab.clock.now() + 50);
    const early = calls.length;
    await simulation.jump(tab.clock.now() + 500);
    await expect.poll(() => calls.length).toBe(2);

    // lose the connection and get it back, showing the same state again
    connection.set(ObjectConnectionState.connecting);
    await expect.poll(() => client.$source.connection.value.status).toBe("connecting");
    connection.set(ObjectConnectionState.online);
    await expect.poll(() => client.$source.connection.value.status).toBe("online");
    await simulation.jump(tab.clock.now() + 500);
    await expect.poll(() => calls.length).toBe(3);

    // leave the article, whose home ended the presence before
    stop();
    await expect.poll(() => calls.length).toBe(4);
    await simulation.jump(tab.clock.now() + 500);

    // send each call with the space, a created presence under a new id
    const sent = calls.map(([method, input]) => [
        method,
        method === "set" ? { ...input, id: typeof input["id"] } : input,
    ]);
    expect([told, early, sent]).toEqual([
        [],
        1,
        [
            ["set", { parent, party, status: "viewing", place: {}, scope: SPACE, id: "string" }],
            ["set", { parent, party, status: "typing", place: {}, scope: SPACE, id: "string" }],
            ["set", { parent, party, status: "typing", place: {}, scope: SPACE, id: "string" }],
            ["delete", { id: "presence-1", scope: SPACE }],
        ],
    ]);
});
