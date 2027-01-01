import type { Environment } from "@destack/environment";
import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { principal, relation } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { nth, present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { ActionCall } from "../declare/call.ts";
import { ActionInput } from "../declare/input.ts";
import {
    defineObject,
    field,
    type MethodInput,
    type ObjectType,
    nested,
    orderable,
    Place,
    presentable,
    tablesOf,
} from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space with the items and cards. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d1");

/** The cards the model has. */
const CARD_COUNT = 8;

/** The moves made at random, about a hundred milliseconds' worth. */
const MOVE_COUNT = 40;

/** Items in a tree, ordered among the siblings under each parent. */
const item = defineObject(
    {
        name: "item",
        plural: "items",
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [nested({ in: "self", optional: true, add: "write", move: "write" }), orderable()],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** Entries ordered within the item a caller gives. */
const entry = defineObject(
    {
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            item: field.reference(item, { delete: "keep" }).local(),
            name: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [orderable({ within: "item" })],
    },
    (method) => ({
        create: method.create(),
    }),
);

/** Cards ordered within their owner's column, the owner filled from the caller. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(),
            status: field.enum(["todo", "done"]).default("todo"),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [orderable({ within: ["owner", "status"], move: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** Tickets ordered within their owner, their state a column outside the ordering. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(),
            size: field.integer({ 1: { title: t`Small` }, 2: { title: t`Large` } }).optional(),
            status: field.state({
                initial: "todo",
                final: ["done"],
                states: {
                    todo: { title: t`To do` },
                    started: { title: t`Started` },
                    done: { title: t`Done` },
                },
                transitions: {
                    start: { from: ["todo"], to: "started", permission: "write" },
                    complete: { from: ["started"], to: "done", permission: "write" },
                },
            }),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [orderable({ within: "owner", move: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** Serve items, cards and tickets over a fresh database of each dialect. */
async function serve(world: Environment) {
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "order",
            ...tablesOf({
                packages: [objectPackage, { objects: { item, entry, card, ticket }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    return await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([item, entry, card, ticket]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: item.package },
    });
}

test("append and move under parents", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string, parentId?: string) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [
                    item.call("create", {
                        spaceId,
                        name,
                        ...(parentId === undefined ? {} : { parent: { id: parentId } }),
                    }),
                ],
            })
            .then(([written]) => written);
    const move = (input: MethodInput<typeof item, "move">) =>
        store.mutate(context.access(), {
            id: RequestId.create(store.environment),
            calls: [item.call("move", { spaceId, ...input })],
        });

    // append two roots and three children of the first
    const first = await create("first");
    const second = await create("second");
    const alpha = await create("a", first.id);
    const beta = await create("b", first.id);
    const gamma = await create("c", first.id);

    // read the children of each parent in order
    const order = async () => {
        const listed = await store.query(context.access(), item.call("list", { spaceId }));

        return [null, first.id, second.id].map((parentId) =>
            listed.items
                .filter((row) => (row.parent?.id ?? null) === parentId)
                .map((row) => row.name),
        );
    };

    // move the last child after the first, then first, then last
    await move({ id: gamma.id, after: alpha.id });
    const between = await order();
    await move({ id: gamma.id, after: null });
    const leading = await order();
    await move({ id: alpha.id });
    const trailing = await order();

    // move one under the other root, and another before it
    await move({ id: beta.id, parent: { id: second.id } });
    await move({ id: alpha.id, parent: { id: second.id }, after: null });

    expect([between, leading, trailing, await order()]).toEqual([
        [["first", "second"], ["a", "c", "b"], []],
        [["first", "second"], ["c", "a", "b"], []],
        [["first", "second"], ["c", "b", "a"], []],
        [["first", "second"], ["c"], ["a", "b"]],
    ]);

    // refuse an anchor under another parent, itself as the anchor, and two places at once
    const refused = [];
    for (const input of [
        { after: alpha.id },
        { after: gamma.id },
        { after: null, position: alpha.position },
    ]) {
        refused.push(await refusal(move({ id: gamma.id, ...input })));
    }
    expect(refused).toEqual([
        [
            "BAD_REQUEST",
            "PLACE_INVALID",
            `place of item is invalid: '${alpha.id}' is not its sibling`,
        ],
        [
            "BAD_REQUEST",
            "PLACE_INVALID",
            `place of item is invalid: '${gamma.id}' is not its sibling`,
        ],
        [
            "BAD_REQUEST",
            "PLACE_INVALID",
            "place of item is invalid: takes either after or position",
        ],
    ]);
});

test("create several at once in their order", async () => {
    // run in a world of its own
    const store = await serve(testSimulation().environment("test"));
    const context = userContext(users.frank, spaceId, { environment: store.environment });

    // create eight cards in one mutation, in the column cards start in
    const names = Array.from({ length: CARD_COUNT }, (_, index) => `Card ${String(index)}`);
    await store.mutate(context.access(), {
        id: RequestId.create(store.environment),
        calls: names.map((name) => card.call("create", { spaceId, name })),
    });

    // read them by position
    const { items } = await store.query(
        context.access(),
        card.call("list", { spaceId, orderBy: { position: "asc" } }),
    );
    expect(items.map((row) => row.name)).toEqual(names);
});

test("create first, after a sibling, or last", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string, after?: string | null) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [
                    item.call("create", {
                        spaceId,
                        name,
                        ...(after === undefined ? {} : { after }),
                    }),
                ],
            })
            .then(([written]) => written);

    // add one last, one first, and one after the first
    const last = await create("last");
    await create("first", null);
    await create("second", last.id);
    const listed = await store.query(context.access(), item.call("list", { spaceId }));

    // refuse a sibling missing from the place
    const refused = await refusal(create("lost", "item-019f0000-0000-7000-8000-000000000000"));

    expect({ order: listed.items.map((row) => row.name), refused }).toEqual({
        order: ["first", "last", "second"],
        refused: [
            "BAD_REQUEST",
            "PLACE_INVALID",
            "place of item is invalid: 'item-019f0000-0000-7000-8000-000000000000' is not its sibling",
        ],
    });
});

test("create an entry first in its item", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const request = () => ({ id: RequestId.create(store.environment) });
    const create = (name: string) =>
        store
            .mutate(context.access(), {
                ...request(),
                calls: [item.call("create", { spaceId, name })],
            })
            .then(([written]) => present(written, "the written item"));
    const add = (of: string, name: string, after?: null) =>
        store.mutate(context.access(), {
            ...request(),
            calls: [
                entry.call("create", {
                    spaceId,
                    item: item.parentOf(item, of),
                    name,
                    ...(after === undefined ? {} : { after }),
                }),
            ],
        });

    // add an entry to one item, then two to another, the second first
    const left = await create("left");
    const right = await create("right");
    await add(left.id, "early");
    await add(right.id, "second");
    await add(right.id, "first", null);
    const listed = await store.query(context.access(), entry.call("list", { spaceId }));
    const order = (of: string) =>
        listed.items.filter((row) => row.item.id === of).map((row) => row.name);

    expect({ left: order(left.id), right: order(right.id) }).toEqual({
        left: ["early"],
        right: ["first", "second"],
    });
});

test("create a card first in its column", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string, status: "todo" | "done", after?: null) =>
        store.mutate(context.access(), {
            id: RequestId.create(store.environment),
            calls: [
                card.call("create", {
                    spaceId,
                    name,
                    status,
                    ...(after === undefined ? {} : { after }),
                }),
            ],
        });

    // fill a column, add one first in it, and one to the other column
    await create("write", "todo");
    await create("review", "todo");
    await create("plan", "todo", null);
    await create("ship", "done", null);
    const listed = await store.query(context.access(), card.call("list", { spaceId }));
    const column = (status: "todo" | "done") =>
        listed.items
            .filter((row) => row.status === status)
            .toSorted((left, right) => (left.position < right.position ? -1 : 1))
            .map((row) => row.name);

    // expect each column in its own order
    expect({ todo: column("todo"), done: column("done") }).toEqual({
        todo: ["plan", "write", "review"],
        done: ["ship"],
    });
});

test("move between field values", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string, status: "todo" | "done") =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [card.call("create", { spaceId, name, status })],
            })
            .then(([written]) => written);

    // read both columns in order
    const order = async () => {
        const listed = await store.query(context.access(), card.call("list", { spaceId }));

        return ["todo", "done"].map((status) =>
            listed.items.filter((row) => row.status === status).map((row) => row.name),
        );
    };

    // fill two columns, then move a card into the other one, after its first card
    await create("write", "todo");
    const review = await create("review", "todo");
    await create("announce", "todo");
    const ship = await create("ship", "done");
    await create("celebrate", "done");
    const input = { spaceId, id: review.id, status: "done", after: ship.id } as const;
    const [moved] = await store.mutate(context.access(), {
        id: RequestId.create(store.environment),
        calls: [card.call("move", input)],
    });
    const after = await order();

    // undo the move by its inverse
    const undone = card.methods.move.inverse?.(
        {
            object: card,
            name: "move",
            input,
            before: review,
            after: moved,
        },
        0,
    );
    await store.mutate(context.access(), {
        id: RequestId.create(store.environment),
        calls: present(undone, "the calls undoing the move"),
    });

    // undo nothing once someone else moved it to another column
    const changed = card.methods.move.inverse?.(
        {
            object: card,
            name: "move",
            input,
            before: review,
            after: moved,
            current: review,
        },
        0,
    );
    expect(changed).toBeUndefined();

    expect([after, await order()]).toEqual([
        [
            ["write", "announce"],
            ["ship", "review", "celebrate"],
        ],
        [
            ["write", "review", "announce"],
            ["ship", "celebrate"],
        ],
    ]);
});

test("move between states along their transitions", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [ticket.call("create", { spaceId, name })],
            })
            .then(([written]) => written);
    const move = (input: MethodInput<typeof ticket, "move">) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [ticket.call("move", { spaceId, ...input })],
            })
            .then(([written]) => written);

    // read each state's column in order
    const order = async () => {
        const listed = await store.query(context.access(), ticket.call("list", { spaceId }));
        const rows = listed.items.toSorted((left, right) =>
            left.position < right.position ? -1 : 1,
        );

        return ["todo", "started"].map((status) =>
            rows.filter((row) => row.status === status).map((row) => row.name),
        );
    };

    // add three tickets, then start the second one first in its column
    const plan = await create("plan");
    const build = await create("build");
    const ship = await create("ship");
    const input = { id: build.id, status: "started", after: null } as const;
    const moved = await move(input);
    const after = await order();

    // refuse a move no transition makes
    const refused = await refusal(move({ id: ship.id, status: "done" }));

    // undo the move by its inverse, which writes back only what the move wrote
    const undone = present(
        ticket.methods.move.inverse?.(
            {
                object: ticket,
                name: "move",
                input: { spaceId, ...input },
                before: build,
                after: moved,
            },
            0,
        ),
        "the calls undoing the move",
    );
    expect(undone.map((call) => call.input)).toEqual([
        { spaceId, id: build.id, status: "todo", position: build.position },
    ]);

    expect({ after, refused, plan: plan.status }).toEqual({
        after: [["plan", "ship"], ["build"]],
        refused: [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot move ticket 'status' from 'todo' to 'done': missing transition",
        ],
        plan: "todo",
    });
});

test("move selected tickets into a column by the move action", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [ticket.call("create", { spaceId, name })],
            })
            .then(([written]) => written);
    const plan = await create("plan");
    const build = await create("build");
    const ship = await create("ship");
    const rows = [plan, build, ship];

    // drop the last two, selected in their order, first in the started column
    const call = present(ticket.action("move").call, "the move action's call");
    const moving: ObjectType = ticket;
    const selection = Place.selected([build, ship].map((row) => ticket.reference(spaceId, row.id)));
    const resolved = call.resolve([selection], { after: null, status: "started" });
    const calls = await call.calls(resolved, {
        context: {
            subject: principal.user.reference("universe", users.frank),
            scope: spaceId,
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        },
        typeOf: () => moving,
        read: async (_type, references) =>
            rows.filter((row) => references.some(({ id }) => id === row.id)),
    });
    await store.mutate(context.access(), {
        id: RequestId.create(store.environment),
        calls: calls.map((each) => moving.call("move", { spaceId, ...each.input })),
    });

    // read the tickets in order with their states
    const listed = await store.query(context.access(), ticket.call("list", { spaceId }));
    const order = listed.items
        .toSorted((left, right) => (left.position < right.position ? -1 : 1))
        .map((row) => [row.name, row.status]);

    // take the size by its field's choices, as people set it
    const size = present(call.inputs.find((input) => input.name === "size")?.type, "the size");
    expect(size.kind === "choice" ? size.choices.map((each) => each.value) : size).toEqual([1, 2]);

    expect({ inputs: calls.map((each) => each.input), order }).toEqual({
        inputs: [
            { id: build.id, status: "started", after: null },
            { id: ship.id, status: "started", after: build.id },
        ],
        order: [
            ["build", "started"],
            ["ship", "started"],
            ["plan", "todo"],
        ],
    });
    expect(plan.status).toBe("todo");
});

test("default a ticket's status to its initial in a creation only", () => {
    const [create, move] = ["create", "move"].map(
        (method) =>
            ActionCall.of(ticket, method).inputs.find((input) => input.name === "status")?.default,
    );

    // expect a move to leave the status as it is
    expect({ create, move }).toEqual({ create: "todo", move: undefined });
});

test("ask for an item's fields and parent, never its place", () => {
    // read what each derived action asks a person for, given nothing
    const asked = Object.fromEntries(
        ["create", "update", "move"].map((method) => {
            const call = ActionCall.of(item, method);

            return [method, ActionInput.asked(call.inputs, {}).map((input) => input.name)];
        }),
    );

    expect(asked).toEqual({
        create: ["parent", "name"],
        update: ["id", "name"],
        move: ["id", "parent"],
    });
});

test("keep a plain list's order", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const move = (input: MethodInput<typeof card, "move">) =>
        store.mutate(context.access(), {
            id: RequestId.create(store.environment),
            calls: [card.call("move", { spaceId, ...input })],
        });

    // fill one column, listing it in a model of both
    const columns: Record<"todo" | "done", string[]> = { todo: [], done: [] };
    for (let index = 0; index < CARD_COUNT; index += 1) {
        const [created] = await store.mutate(context.access(), {
            id: RequestId.create(store.environment),
            calls: [
                card.call("create", { spaceId, name: `Card ${String(index)}`, status: "todo" }),
            ],
        });
        columns.todo.push(created.id);
    }
    const ids = [...columns.todo];

    // move a card after another, first or last in either column, drawn at random
    for (let round = 0; round < MOVE_COUNT; round += 1) {
        const [drawn = 0, side = 0, place = 0] = world.random.bytes(3);
        const id = nth(ids, drawn % ids.length);
        const status = side % 2 === 0 ? "todo" : "done";
        columns.todo = columns.todo.filter((each) => each !== id);
        columns.done = columns.done.filter((each) => each !== id);
        const column = columns[status];
        const index = place % (column.length + 2);
        const after = index === 0 ? null : column[index - 1];
        await move({ id, status, ...(after === undefined ? {} : { after }) });
        column.splice(Math.min(index, column.length), 0, id);
    }

    // move two cards after the same one at once
    const [anchor, left, right] = [nth(ids, 0), nth(ids, 1), nth(ids, 2)];
    for (const status of ["todo", "done"] as const) {
        columns[status] = columns[status].filter((each) => each !== left && each !== right);
    }
    const status = columns.todo.includes(anchor) ? "todo" : "done";
    await Promise.all([
        move({ id: left, status, after: anchor }),
        move({ id: right, status, after: anchor }),
    ]);

    // read both columns by position, the two in either order
    const { items } = await store.query(
        context.access(),
        card.call("list", { spaceId, orderBy: { position: "asc" } }),
    );
    const read = (column: string) =>
        items.filter((row) => row.status === column).map((row) => row.id);
    const pair = read(status)
        .slice(columns[status].indexOf(anchor) + 1)
        .slice(0, 2);
    columns[status].splice(columns[status].indexOf(anchor) + 1, 0, ...pair);

    expect([pair.toSorted(), read("todo"), read("done")]).toEqual([
        [left, right].toSorted(),
        columns.todo,
        columns.done,
    ]);
    expect(new Set(items.map((row) => row.position)).size).toBe(CARD_COUNT);
});

test("order within a field and the nesting's parent", () => {
    // nest shapes in shapes, ordering each among its siblings on one board
    const shape = defineObject({
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        fields: { board: field.string() },
        access: { permissions: ["write"] },
        traits: [
            nested({ in: "self", optional: true, add: "write", move: "write" }),
            orderable({ within: ["board", "parent"] }),
        ],
    });

    expect(shape.ordering).toEqual({ within: ["board", "parentId"] });
});

test("show a place on the face", () => {
    // declare presentable shapes nested in shapes, ordered within their board and parent
    const shape = defineObject({
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        fields: { board: field.string(), title: field.string(), note: field.string() },
        access: { permissions: ["write"] },
        traits: [
            nested({ in: "self", optional: true, add: "write", move: "write" }),
            orderable({ within: ["board", "parent"] }),
            presentable({ title: "title" }),
        ],
    });

    // guard the note alone, so the default order needs no read
    const fields = ["board", "parentId", "position", "title", "note"];
    expect(fields.filter((name) => name in shape.guards)).toEqual(["note"]);
});

test("refuse a move on the ordering of nested objects", () => {
    const conflict = new TypeError(
        "object 'leaf' nests, so its nesting declares move, not its ordering",
    );

    // refuse a move on both the nesting and the ordering
    expect(() =>
        defineObject({
            name: "leaf",
            plural: "leaves",
            title: t`${plural(argument("count"), { one: "leaf", other: "leaves" })}`,
            scope: space,
            access: { permissions: ["write"] },
            traits: [
                nested({ in: "self", optional: true, add: "write", move: "write" }),
                orderable({ move: "write" }),
            ],
        }),
    ).toThrow(conflict);

    // refuse a move on the ordering alone
    expect(() =>
        defineObject({
            name: "leaf",
            plural: "leaves",
            title: t`${plural(argument("count"), { one: "leaf", other: "leaves" })}`,
            scope: space,
            access: { permissions: ["write"] },
            traits: [
                nested({ in: "self", optional: true, add: "write" }),
                orderable({ move: "write" }),
            ],
        }),
    ).toThrow(conflict);
});

test("append by field value", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const store = await serve(world);
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (name: string, status: "todo" | "done") =>
        store
            .mutate(context.access(), {
                id: RequestId.create(store.environment),
                calls: [card.call("create", { spaceId, name, status })],
            })
            .then(([written]) => written);

    // fill two columns in turns
    await create("write", "todo");
    await create("ship", "done");
    await create("review", "todo");
    await create("celebrate", "done");
    const listed = await store.query(context.access(), card.call("list", { spaceId }));
    const column = (status: string) =>
        listed.items.filter((row) => row.status === status).map((row) => row.name);

    expect([column("todo"), column("done")]).toEqual([
        ["write", "review"],
        ["ship", "celebrate"],
    ]);
});
