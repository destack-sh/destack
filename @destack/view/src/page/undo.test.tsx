import { testWorld } from "../test/browser.ts";
import { argument, plural, t } from "@destack/locale";
import { none, principal, relation } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { defineAction, defineObject, field } from "@destack/object";
import { ObjectRemote, type UndoSelection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import type { Environment } from "@destack/environment";
import { ActionHost, ActionRegistry } from "./action.ts";
import { PageUndo } from "./undo.ts";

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

/** A card on a board. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: board,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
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

/** A mark on a board, whose creation undo leaves alone. */
const mark = defineObject(
    {
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
        scope: board,
        fields: { owner: field.reference(principal.user).caller(), label: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create({ isUndoable: false }) }),
);

/** The board the cards are on. */
const BOARD_ID = schema.identifier("board").parse("board-01996ab0-0000-7000-8000-000000000001");

/** The person editing the cards. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** Open a board's cards offline, predicting every change locally. */
async function openClient(environment: Environment) {
    // keep the cards in a local database whose server never answers
    const storage = await TestDatabase.create(DeviceReplica.tables({ card, mark }), {
        environment,
    });
    await DeviceReplica.migrate(storage.database, BOARD_ID, { card, mark });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { card, mark },
        scope: BOARD_ID,
        caller: USER,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    return client;
}

test("undo and redo across stacks", async () => {
    // open two scopes' clients and close their groups at the page's gestures
    const { simulation, tab } = testWorld();
    const [first, second] = [await openClient(tab), await openClient(tab)];
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const undo = new PageUndo([first.$undoStack, second.$undoStack]);
    undo.listen(stopping.signal);
    const titles = async () =>
        Promise.all(
            [first, second].map(async (client) =>
                (await client.$database.select({ title: card.table.title }).from(card.table)).map(
                    (row) => row.title,
                ),
            ),
        );

    // create a card in each scope, retitle the first's, then the second's twice a gesture apart
    const { id: apple } = await first.card.create({ title: "a" }).predicted;
    const { id: bread } = await second.card.create({ title: "b" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    await first.card.update({ id: apple, title: "a1" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    await second.card.update({ id: bread, title: "b1" }).predicted;
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await second.card.update({ id: bread, title: "b2" }).predicted;

    // follow that the page can undo, and not yet redo
    const can = () => ({ undo: undo.canUndo(), redo: undo.canRedo() });
    await expect.poll(can).toEqual({ undo: true, redo: false });

    // undo the newest group of either scope each time, then redo the last undone
    const steps = [
        { step: () => undo.undo(), titles: [["a1"], ["b1"]] },
        { step: () => undo.undo(), titles: [["a1"], ["b"]] },
        { step: () => undo.undo(), titles: [["a"], ["b"]] },
        { step: () => undo.redo(), titles: [["a1"], ["b"]] },
    ];
    const done = [];
    for (const { step } of steps) {
        done.push(await step());
        done.push(await titles());
    }
    // toggle each group, none started by an action
    expect(done).toEqual(steps.flatMap(({ titles: expected }) => [null, expected]));
    await expect.poll(can).toEqual({ undo: true, redo: true });
});

test("close only groups changed since the last gesture", async () => {
    // follow two scopes' stacks, counting the closes of each
    const { tab } = testWorld();
    const [first, second] = [await openClient(tab), await openClient(tab)];
    const stacks = [first.$undoStack, second.$undoStack];
    const closes = stacks.map((stack) => vi.spyOn(stack, "close"));
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    new PageUndo(stacks).listen(stopping.signal);
    const press = () => {
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

        return closes.map((close) => close.mock.calls.length);
    };

    // press twice, change the second scope, and press twice again
    const before = [press(), press()];
    await second.card.create({ title: "b" }).predicted;
    const after = [press(), press()];
    expect({ before, after }).toEqual({
        before: [
            [1, 1],
            [1, 1],
        ],
        after: [
            [1, 2],
            [1, 2],
        ],
    });
});

test("allow undo once a change queues", async () => {
    // open a client with a card and nothing to undo
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const { id } = await client.card.create({ title: "a" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    const undo = new PageUndo([client.$undoStack]);
    undo.listen(stopping.signal);
    await client.$undoStack.close();

    // retitle the card as an editor calls, and undo it before its prediction
    const updated = client.$call(card, "update", { id, title: "a1" });
    await Promise.resolve();
    const isEnabled = undo.canUndo();
    const undone = await undo.undo();
    await updated.predicted;
    const titles = await client.$database.select({ title: card.table.title }).from(card.table);

    // undo takes back the retitle
    expect([isEnabled, undone, titles]).toEqual([true, null, [{ title: "a" }]]);
});

test("redo after a change undo leaves alone", async () => {
    // retitle a card and undo it
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const undo = new PageUndo([client.$undoStack]);
    undo.listen(stopping.signal);
    const { id } = await client.card.create({ title: "a" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    await client.card.update({ id, title: "a1" }).predicted;
    await undo.undo();

    // create a mark, then redo the retitle
    await client.mark.create({ label: "seen" }).predicted;
    await expect.poll(() => undo.canRedo()).toBe(true);
    await undo.redo();
    const titles = await client.$database.select({ title: card.table.title }).from(card.table);
    expect(titles).toEqual([{ title: "a1" }]);
});

test("redo while an undo runs", async () => {
    // retitle a card
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const undo = new PageUndo([client.$undoStack]);
    undo.listen(stopping.signal);
    const { id } = await client.card.create({ title: "a" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    await client.card.update({ id, title: "a1" }).predicted;

    // undo and redo at once
    const undone = undo.undo();
    await Promise.resolve();
    const isEnabled = undo.canRedo();
    const toggled = await Promise.all([undone, undo.redo()]);
    const titles = await client.$database.select({ title: card.table.title }).from(card.table);
    expect([isEnabled, toggled, titles]).toEqual([true, [null, null], [{ title: "a1" }]]);
});

/** Rename a card, as a person does from a button. */
const rename = defineAction({ name: "rename", title: t`Rename`, icon: "circle" });

test("undo an action where it ran", async () => {
    // rename a card from a button, as an action the page notes on the change's group
    const { tab } = testWorld();
    const client = await openClient(tab);
    const { id } = await client.card.create({ title: "Apples" }).predicted;
    const actions = new ActionRegistry();
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map([[BOARD_ID, client]]),
            scope: BOARD_ID,
            installation: "installation-1",
            person: USER,
        },
        stopping.signal,
    );
    const undo = actions.undo();
    actions.handle(rename, {
        run: () => void client.card.update({ id, title: "Pears" }),
    });
    const button = document.createElement("button");
    const elsewhere = document.createElement("input");
    document.body.append(button, elsewhere);
    onTestFinished(() => {
        button.remove();
        elsewhere.remove();
    });
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await actions.run(rename, button);
    await expect.poll(() => undo.canUndo()).toBe(true);

    // move on, then undo: back to the old title, named by the action, focused where it ran
    elsewhere.focus();
    const run = await undo.undo();
    const [row] = await client.$database.select({ title: card.table.title }).from(card.table);

    expect([
        run?.action.name,
        run?.place === button,
        document.activeElement === button,
        row?.title,
    ]).toEqual(["rename", true, true, "Apples"]);
});

test("restore an edit's selection on undo and redo", async () => {
    // track a selection that records each restore
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const { id } = await client.card.create({ title: "Apples" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    const restored: string[] = [];
    let current = "before";
    const selection = (name: string): UndoSelection => ({
        restore: () => void restored.push(name),
        read: () => selection(current),
    });
    const undo = new PageUndo([client.$undoStack]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    undo.listen(stopping.signal);

    // rename the card as an edit with a selection, move the selection, then undo and redo
    await undo.select(selection("before"), () => client.card.update({ id, title: "Pears" }))
        .predicted;
    current = "after";
    await expect.poll(() => undo.canUndo()).toBe(true);
    const toggled = [await undo.undo(), await undo.redo()];

    // restore the selection from before the edit, then from before the undo
    expect([toggled, restored]).toEqual([
        [null, null],
        ["before", "after"],
    ]);
    await expect
        .poll(() => ({ undo: undo.canUndo(), redo: undo.canRedo() }))
        .toEqual({ undo: true, redo: false });
});

test("restore each group's first selection", async () => {
    // edit twice in one group, then once in a later group
    const { simulation, tab } = testWorld();
    const client = await openClient(tab);
    const { id } = await client.card.create({ title: "Apples" }).predicted;
    await simulation.jump(tab.clock.now() + 1000);
    const restored: string[] = [];
    const selection = (name: string): UndoSelection => ({
        restore: () => void restored.push(name),
        read: () => selection("current"),
    });
    const undo = new PageUndo([client.$undoStack]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    undo.listen(stopping.signal);
    const retitle = (name: string, title: string) =>
        undo.select(selection(name), () => client.card.update({ id, title })).predicted;
    await retitle("first", "Pears");
    await retitle("second", "Plums");
    await simulation.jump(tab.clock.now() + 1000);
    await retitle("third", "Figs");
    await expect.poll(() => undo.canUndo()).toBe(true);

    // undo both groups, each restoring the selection before its first edit
    await undo.undo();
    await undo.undo();
    expect(restored).toEqual(["third", "first"]);
});
