import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { waitAborted, yieldToEventLoop } from "@destack/environment";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { defineObject, field, ObjectConnectionState, presentable } from "@destack/object";
import { ObjectRemote, type ObjectReplica, Observable, Subscription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { destackTheme } from "@destack/theme/declare";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { ViewMount } from "../page/context.ts";
import { renderView } from "../page/mount.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { testWorld } from "../test/browser.ts";
import { testMount } from "../test/frame.ts";
import { followUnread } from "./unread.ts";

/** A letter a person reads by opening it. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            isRead: field.boolean().default(false),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
        traits: [presentable({ unread: { when: { isRead: false }, read: "read" } })],
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        read: method.mutation({ title: t.context("action")`Mark as read`, permission: "write" }),
    }),
);

test("mark a letter as read once the server's answer is there", async () => {
    // keep a letter on the device
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const { context } = testMount(null);
    const spaceId = schema.identifier("space").parse(context.space);
    const storage = await TestDatabase.create(DeviceReplica.tables({ letter }), { environment });
    await DeviceReplica.migrate(storage.database, spaceId, { letter });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { letter },
        scope: spaceId,
        caller: context.user,
        remote: {
            ...ObjectRemote.unanswered(),
            connection: new Observable(ObjectConnectionState.online),
        },
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    const created = await client.letter.create({ title: "Hello" }).predicted;

    // answer that it is read, then unread once the server answers, then unread again
    const answers = [true, false, true, false].map(() => Promise.withResolvers<void>());
    vi.spyOn(client.$source, "rows").mockImplementation(() =>
        Subscription.from({
            ready: Promise.resolve(),
            read: async () => [],
            latest: () => undefined,
            async *watch(signal) {
                for (const [sequence, answer] of answers.entries()) {
                    await answer.promise;
                    const position = { log: "letters", epoch: "0", sequence };
                    yield {
                        value: [{ ...created, isRead: sequence % 2 === 0 }],
                        position,
                        isComplete: sequence > 0,
                    };
                }
                await waitAborted(signal);
            },
            close: async () => {},
        }),
    );
    vi.spyOn(client, "$check").mockImplementation(() =>
        Subscription.once(Promise.resolve(true), { log: "letters", epoch: "0", sequence: 0 }),
    );
    const calls: unknown[] = [];
    const call = client.$call.bind(client);
    vi.spyOn(client, "$call").mockImplementation((object, name, input) => {
        calls.push([object.name, name, input]);

        return call(object, name, input);
    });

    // open the letter
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const clients = new Map<string, ObjectReplica>([[spaceId, client]]);
    const actions = new ActionRegistry();
    actions.attach(
        {
            open: ActionHost.closed,
            clients,
            scope: spaceId,
            installation: context.installation.id,
            person: context.user,
        },
        closing.signal,
    );
    const element = document.createElement("main");
    const Opened = () => {
        followUnread(() => [letter.reference(spaceId, created.id)]);

        return <p>Opened</p>;
    };
    onTestFinished(
        renderView(() => <Opened />, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context,
                clients: () => clients,
                signal: closing.signal,
                open: ActionHost.closed,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    const counts: number[] = [];
    for (const answer of answers) {
        answer.resolve();
        for (let turn = 0; turn < 5; turn++) {
            await yieldToEventLoop();
        }
        counts.push(calls.length);
    }

    // expect one call, at the server's first answer
    expect({ counts, calls }).toEqual({
        counts: [0, 1, 1, 1],
        calls: [["letter", "read", { id: created.id }]],
    });
});
