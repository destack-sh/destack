import { destackTheme } from "@destack/theme/declare";
import { ViewMount } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";
import { testWorld } from "../test/browser.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { none, principal, relation } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { defineObject, field, type TextBuffer, type TextRope } from "@destack/object";
import {
    ObjectRemote,
    type ObjectReplica,
    Submission,
    type UndoSelection,
} from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, nth, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import type { Environment } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { JSX } from "../solid/component.ts";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { renderView } from "../page/mount.ts";
import { createEffect, createSignal } from "../solid/reactive.ts";
import { useTextField } from "./text.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { openOfflineReplica } from "@destack/object/test";
import { settingReplica } from "@destack/setting/test";

/** A notebook with notes. */
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
    access: {
        permissions: { read: none() },
    },
});

/** A note with a body. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: notebook,
        fields: { owner: field.reference(principal.user).caller(), body: field.text() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** The notebook the notes are in. */
const SCOPE = schema.identifier("notebook").parse("notebook-01996ab0-0000-7000-8000-000000000001");

/** A second scope the same replica serves, for a scope change. */
const OTHER = schema.identifier("notebook").parse("notebook-01996ab0-0000-7000-8000-000000000002");

/** The person writing the notes. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** Refuse a call a test page cannot make. */
function refuse(target: string): never {
    throw new TypeError(`the test page reaches no '${target}'`);
}

/** Open the notes offline, predicting every change locally. */
async function openClient(environment: Environment) {
    const storage = await TestDatabase.create(DeviceReplica.tables({ note }), { environment });
    await DeviceReplica.migrate(storage.database, SCOPE, { note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note },
        scope: SCOPE,
        caller: USER,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    return client;
}

/** Collect each new text a buffer yields, and whether its watch ended. */
function follow(buffer: TextBuffer, signal: AbortSignal) {
    const texts: string[] = [];
    const followed = { texts, isEnded: false };
    void (async () => {
        // note each text that differs from the last
        for await (const rope of buffer.watch(signal)) {
            const text = textOf(rope);
            if (texts.at(-1) !== text) {
                texts.push(text);
            }
        }
        followed.isEnded = true;
    })();

    return followed;
}

/** Read a rope's visible characters. */
function textOf(rope: TextRope): string {
    return rope.read().text();
}

/** Render a view of the notes on a page with its actions, for the running test. */
async function render(
    view: () => JSX.Element,
    page: {
        readonly client: ObjectReplica;
        readonly actions: ActionRegistry;
        readonly environment: BrowserEnvironment;
    },
): Promise<void> {
    // open the person's settings
    const { client, actions, environment } = page;
    const settings = await openOfflineReplica(
        USER,
        { ...settingReplica, objects: {} },
        environment,
    );

    // attach the notes to the page's actions
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[SCOPE, client]]),
            scope: SCOPE,
            installation: "installation-1",
            person: USER,
        },
        stopping.signal,
    );

    // render the view
    const element = document.createElement("main");
    onTestFinished(
        renderView(view, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: {
                        id: "installation-01996ab0-0000-7000-8000-000000000006",
                        name: "home",
                    },
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: "notes",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root: "/notes",
                    universe: "https://universe.destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: USER,
                }),
                clients: () =>
                    new Map<string, ObjectReplica>([
                        [SCOPE, client],
                        [OTHER, client],
                        [USER.id, settings],
                    ]),
                signal: new AbortController().signal,
                open: refuse,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment,
        }),
    );
}

test("edit a text field through the page's undo, a buffer per opening", async () => {
    // open a note, with the page's undo over its replica
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const { id } = await client.note.create({ body: [{ text: "Apples" }] }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    const actions = new ActionRegistry();
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());

    // render the note's body in a scope the test changes, noting each buffer and its first text
    const [scope, setScope] = createSignal<string>(SCOPE, { ownedWrite: true });
    const buffers: TextBuffer[] = [];
    const opened: string[] = [];
    const Body = () => {
        const text = useTextField(note, id, "body", { scope });
        createEffect(text, (buffer) => {
            buffers.push(buffer);
            opened.push(textOf(buffer.read()));
        });

        return undefined;
    };
    await render(() => <Body />, { client, actions, environment: tab });
    await expect.poll(() => buffers.map((buffer) => textOf(buffer.read()))).toEqual(["Apples"]);
    const first = nth(buffers, 0);
    const followed = follow(first, stopping.signal);

    // append through the buffer under a selection, then undo it
    const restored: string[] = [];
    const selection: UndoSelection = {
        restore: () => void restored.push("before"),
        read: () => selection,
    };
    await actions.select(selection, () =>
        first.edit((transaction) => transaction.change({ from: 6, to: 6, insert: " and pears" })),
    ).predicted;
    await expect.poll(() => actions.undo().canUndo()).toBe(true);
    await actions.undo().undo();
    await expect.poll(() => textOf(first.read())).toBe("Apples");

    // change the scope: a new buffer on a new document, and the old one's watch ends
    setScope(OTHER);
    await expect.poll(() => buffers.length).toBe(2);
    const second = nth(buffers, 1);
    await expect.poll(() => textOf(second.read())).toBe("Apples");

    // yield the edit and its undo, then end with the closed document
    await expect
        .poll(() => followed)
        .toEqual({
            texts: ["Apples", "Apples and pears", "Apples"],
            isEnded: true,
        });

    // open each buffer on the note's text
    expect([restored, second === first, opened]).toEqual([["before"], false, ["Apples", "Apples"]]);
});

test("report a text edit that fails", async () => {
    // open a note on a page that shows failures
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const { id } = await client.note.create({ body: [{ text: "Apples" }] }).predicted;
    const actions = new ActionRegistry({ environment: tab });
    const failures: string[] = [];
    const messages = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    onTestFinished(
        actions.report(({ message }) => void failures.push(messages.render(message("failure")))),
    );
    const buffers: TextBuffer[] = [];
    const Body = () => {
        const text = useTextField(note, id, "body", { scope: () => SCOPE });
        createEffect(text, (buffer) => void buffers.push(buffer));

        return undefined;
    };
    await render(() => <Body />, { client, actions, environment: tab });
    await expect.poll(() => buffers.length).toBe(1);

    // fail the call of an edit by a fault of the store
    const fault = new TypeError("store is broken");
    const failed = Promise.reject(fault);
    const call = vi.spyOn(client, "$call").mockReturnValue(new Submission(failed, failed));
    onTestFinished(() => call.mockRestore());
    const edited = nth(buffers, 0).edit((transaction) =>
        transaction.change({ from: 6, to: 6, insert: "!" }),
    );
    await expect(Promise.resolve(edited)).rejects.toBe(fault);
    await expect.poll(() => failures.length).toBe(1);

    // show it to the person, with its cause in the log
    const logged = simulation.telemetry.logs.flatMap(({ eventName, attributes }) =>
        eventName === "exception" ? [attributes?.["exception.message"]] : [],
    );
    expect({ failures, logged }).toEqual({
        failures: ["Could not edit \u2068note\u2069"],
        logged: ["store is broken"],
    });
});
