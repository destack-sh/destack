import { principal, relation } from "@destack/access";
import { type RelationalQueryBuilder, TABLE, type Table } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { graph, PackageVersion } from "@destack/package";
import { type JsonValue, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import {
    Answer,
    comment,
    defineHandler,
    defineObject,
    definePackage,
    field,
    HANDLER_KIND,
    ObjectHandlerClient,
    ObjectHandlerRequest,
    ObjectHandlerServer,
    type MethodCall,
    nested,
    OBJECT_KIND,
    ObjectDescription,
    type ObjectType,
    PACKAGE_KIND,
    RICH_TEXT,
    StoreRequest,
    textChunk,
    tracked,
    trashable,
} from "../index.ts";
import { describePackage } from "../inspect/index.ts";
import objectPackage from "../package.ts";
import { testIdentity, TestObjectStore, testServerContext, testSimulation } from "../test/index.ts";
import { note, notesPackage } from "../test/note.ts";
import { users } from "../../tests/fixture/user.ts";

/** The package of the lists. */
const LISTS_PACKAGE = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b4",
    name: "@example/lists",
    version: "2027.1.0",
});

/** The space. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000611",
);

/** Access for the person who made an object. */
const OWNED = {
    permissions: { read: relation("owner"), write: relation("owner") },
} as const;

/** Lists of tasks. */
const list = defineObject(
    {
        name: "list",
        plural: "lists",
        title: t`${plural(argument("count"), { one: "list", other: "lists" })}`,
        scope: [principal.space],
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            name: field.string().labeled(t.context("label")`name`),
        },
        access: OWNED,
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete({ permission: "write" }),
        /** Read tasks in each way a handler asks for them. */
        inspect: method.query({
            title: t.context("action")`Inspect`,
            permission: "read",
            output: schema.record(schema.string(), schema.json()),
        }),
    }),
    { package: LISTS_PACKAGE },
);

/** Tasks in a list, some blocked by another one. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            name: field.string().labeled(t.context("label")`name`),
            rank: field.integer().labeled(t.context("label")`rank`),
            token: field.string().sensitive().hidden(),
            notes: field.text(RICH_TEXT).labeled(t.context("label")`notes`),
            commentCount: field.rollup("count", "comments").hidden(),
            blocker: field
                .reference((): ObjectType => task)
                .optional()
                .labeled(t.context("label")`blocker`),
        },
        access: {
            permissions: { ...OWNED.permissions, comment: relation("owner") },
            reserved: ["comment"],
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [
            tracked({ by: "read" }),
            nested({ in: list, add: "write", delete: "cascade" }),
            trashable({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LISTS_PACKAGE },
);

/** The lists and their tasks. */
const lists = definePackage({ ...testIdentity, objects: [list, task] }, { package: LISTS_PACKAGE });

/** The identifiers of two lists. */
const LISTS = [1, 2].map((each) =>
    list.identifier(`list-01996ab0-0000-7000-8000-00000000070${each}`),
);

/** The identifiers of four tasks. */
const TASKS = [1, 2, 3, 4].map((each) =>
    task.identifier(`task-01996ab0-0000-7000-8000-00000000080${each}`),
);

/** A query of the tasks. */
type TaskQuery = NonNullable<Parameters<RelationalQueryBuilder<typeof task.table>["findMany"]>[0]>;

/** The conditions and orders a handler may read by, each in every form it has. */
const QUERIES: Readonly<Record<string, TaskQuery>> = {
    all: {},
    key: { where: { id: present(TASKS[0], "a task") } },
    "key and column": { where: { id: present(TASKS[0], "a task"), name: "Other" } },
    column: { where: { name: "Plan" } },
    comparison: { where: { rank: { gte: 2 } } },
    parent: { where: { parent: { id: present(LISTS[0], "a list") } } },
    parents: { where: { parent: { id: { in: LISTS } } } },
    reference: { where: { blocker: task.reference(SPACE.id, present(TASKS[0], "a task")) } },
    references: {
        where: {
            blocker: { in: TASKS.slice(0, 2).map((id) => task.reference(SPACE.id, id)) },
        },
    },
    null: { where: { blocker: { isNull: true } } },
    "not null": { where: { blocker: { isNotNull: true } } },
    nested: {
        where: {
            AND: [
                {
                    OR: [
                        { parent: { id: present(LISTS[0], "a list") } },
                        { blocker: { isNull: true } },
                    ],
                },
                { NOT: { name: "Plan" } },
            ],
        },
    },
    "sorted by a column": { orderBy: { rank: "desc" }, limit: 2 },
    "sorted by a reference": { orderBy: { parent: "desc", rank: "asc" } },
};

/** Pass a value through JSON. */
function travel(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
}

/** Read the tasks by every query in each way a handler reads. */
async function inspect(call: MethodCall): Promise<Record<string, JsonValue>> {
    const found: Record<string, JsonValue> = {};
    const [table, type, whole] = [call.read(task.table), call.read(task), call.reveal(task)];
    const readers = {
        table: async (query: TaskQuery) => [
            await table.findMany(query),
            await table.findFirst(query),
        ],
        type: async (query: TaskQuery) => [await type.findMany(query), await type.findFirst(query)],
        whole: async (query: TaskQuery) => [
            await whole.findMany(query),
            await whole.findFirst(query),
        ],
    };
    for (const [through, reader] of Object.entries(readers)) {
        for (const [name, query] of Object.entries(QUERIES)) {
            const [rows, first = null] = await reader(query);
            found[`${through}, ${name}`] = schema.json().parse(travel([rows, first]));
        }
    }

    // read them by how many comments each has
    const commented = await type.findMany({ where: { commentCount: { gt: 0 } } });
    const busiest = await type.findMany({
        orderBy: { commentCount: "desc", rank: "asc" },
        limit: 2,
    });
    found["comments"] = [commented, busiest].map((rows) =>
        rows.map((row) => [row.id, row.commentCount]),
    );

    // read their notes in the order of their text
    const chunks = await call.read(textChunk).findMany({
        where: { parent: { id: { in: TASKS } }, field: "notes" },
        orderBy: { text: "asc" },
    });
    found["texts"] = chunks.map(({ parent, field: name, text }) => [parent.id, name, text]);

    return found;
}

/** Serve the lists with their handler in the store's process, or in an isolate. */
async function open(isIsolated: boolean) {
    // describe the package as its build does
    const simulation = testSimulation();
    const environment = simulation.environment("store");
    const handler = defineHandler(
        list,
        {
            inspect: async (call) => await inspect(call),
            update: { authorize: async () => {}, handle: async (_call, next) => await next() },
        },
        { package: list.package },
    );
    const symbol = graph.Moniker.of({ packageId: lists.id, module: "src/index.ts", name: "lists" });
    const context = await testServerContext(list.package, SPACE.id, environment);

    // pass each message through JSON
    const server = new ObjectHandlerServer({
        handlers: [handler],
        packages: [lists],
        server: context,
        session: async (request) => {
            const asked = StoreRequest.parse(travel(request));

            return await objects.store.handlerHost.answer(client.subject, asked);
        },
    });
    const sent: ObjectHandlerRequest[] = [];
    const connect = (): ObjectHandlerClient =>
        new ObjectHandlerClient({
            server: context,
            declarations: [
                ...[list, task].map((type) => ({
                    symbol,
                    ...OBJECT_KIND.identity,
                    description: ObjectDescription.of(type),
                })),
                { symbol, ...HANDLER_KIND.identity, description: handler.describe() },
                { symbol, ...PACKAGE_KIND.identity, description: describePackage(lists) },
            ],
            send: async (request) => {
                const received = ObjectHandlerRequest.parse(travel(request));
                sent.push(received);
                await asked?.(received);

                return Answer.parse(travel(await server.answer(received)));
            },
        });
    const client = connect();
    let asked: ((request: ObjectHandlerRequest) => Promise<void>) | undefined;
    const tables: readonly Table[] = [...list.tables, ...task.tables];
    const objects = await TestObjectStore.open({
        simulation,
        scope: SPACE,
        tables: isIsolated ? tables : [],
        packages: [objectPackage, notesPackage, ...(isIsolated ? [] : [lists])],
        handlers: isIsolated ? [] : [handler],
        ...(isIsolated ? { handlerClients: [client] } : {}),
    });

    // make two lists with four tasks, one of them in the trash
    const alice = objects.as(users.alice).client(lists);
    const { scope } = objects;
    for (const [index, id] of LISTS.entries()) {
        await alice.list.create({ scope, id, name: `List ${index}` });
    }
    const blockers = [undefined, TASKS[0], TASKS[1], undefined];
    for (const [index, id] of TASKS.entries()) {
        const blocker = blockers[index];
        await alice.task.create({
            scope,
            id,
            parent: { id: present(LISTS[index % 2], "a list") },
            name: index === 0 ? "Plan" : `Task ${index}`,
            rank: index,
            token: `secret ${index}`,
            notes: [{ text: `notes ${index}` }],
            ...(blocker === undefined ? {} : { blocker: task.reference(scope, blocker) }),
        });
    }
    await alice.task.delete({ scope, id: present(TASKS[3], "a task") });

    // comment twice on the third task and once on the first
    for (const index of [2, 2, 0]) {
        const parent = task.reference(scope, present(TASKS[index], "a task"));
        const body = [{ text: "Looks good" }];
        await objects.as(users.alice).client(objectPackage).comment.create({ scope, parent, body });
    }
    const read = async () => await alice.list.inspect({ scope, id: present(LISTS[0], "a list") });

    return {
        objects,
        client,
        sent,
        read,
        /** Serve the package by a new client, as an update does. */
        replace: () => objects.store.apply(objects.store.servers, [connect()]),
        /** Run something while a handler runs, in its run. */
        during: (run: (request: ObjectHandlerRequest) => Promise<void>) => {
            asked = run;
        },
    };
}

test("read the same in an isolate as in the store's process", async () => {
    const [local, isolated] = [await open(false), await open(true)];
    await using _local = local.objects;
    await using _isolated = isolated.objects;
    const expected = await local.read();
    const found = await isolated.read();

    // run one of them in the isolate, and find tasks by every query but the one that matches none
    expect([local.sent.length, isolated.sent.length]).toEqual([0, 1]);
    expect(
        Object.entries(expected)
            .filter(([, rows]) => JSON.stringify(rows) === "[[],null]")
            .map(([name]) => name),
    ).toEqual(["table, key and column", "type, key and column", "whole, key and column"]);
    expect(found).toEqual(expected);
    expect(found["comments"]).toEqual([
        [
            [TASKS[0], 1],
            [TASKS[2], 2],
        ],
        [
            [TASKS[2], 2],
            [TASKS[0], 1],
        ],
    ]);
    expect(found["texts"]).toEqual(TASKS.map((id, index) => [id, "notes", `notes ${index}`]));
});

test("read only the texts of the installation's own types", async () => {
    // write a text of another package's note beside the tasks' ones
    const { objects, client, read, during } = await open(true);
    await using _ = objects;
    const { scope, database } = objects;
    const [own] = await database.select().from(textChunk.table).limit(1);
    const chunk = present(own, "a chunk of a task");
    const foreign = note.reference(
        scope,
        note.identifier("note-01996ab0-0000-7000-8000-000000000901"),
    );
    const id = schema.identifier("chunk").parse("chunk-01996ab0-0000-7000-8000-000000000902");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(textChunk.table).values({
                ...chunk,
                id,
                parentPackageId: foreign.packageId,
                parentType: foreign.type,
                parentId: foreign.id,
                text: "foreign",
            }),
    );

    // delete a list with its tasks for good, once none of them blocks another list's
    const alice = objects.as(users.alice).client(lists);
    await alice.task.update({ scope, id: present(TASKS[2], "a task"), blocker: null });
    await alice.list.delete({ scope, id: present(LISTS[1], "a list") });

    // ask the store directly while a handler runs
    const answers: Record<string, unknown> = {};
    const requests = {
        all: {},
        "another package": { where: { id } },
        "another package or any": { where: { OR: [{ id }, { NOT: { id } }] } },
        "a deleted task": { where: { parent: { id: TASKS[1] } } },
        whole: { columns: "all" },
    };
    during(async ({ run }) => {
        for (const [name, query] of Object.entries(requests)) {
            const table = textChunk.table[TABLE].sqlName;
            const asked = { kind: "findMany", columns: "logged", table, ...query };
            const answer = await objects.store.handlerHost.answer(
                client.subject,
                StoreRequest.parse({ run, request: asked }),
            );
            answers[name] =
                "error" in answer
                    ? answer.error.message
                    : schema
                          .array(schema.looseObject({ text: schema.string() }))
                          .parse(answer.result)
                          .map(({ text }) => text)
                          .toSorted();
        }
    });
    await read();
    const texts = ["notes 0", "notes 2"];
    expect(answers).toEqual({
        all: texts,
        "another package": [],
        "another package or any": texts,
        "a deleted task": [],
        whole: `table '${textChunk.table[TABLE].sqlName}' is forbidden: handlers can only read tables of their installation's types`,
    });
});

test("finish a call while its client is replaced", async () => {
    // replace the client once the handler of a call runs
    const { objects, sent, replace, during } = await open(true);
    await using _ = objects;
    const { scope } = objects;
    const id = present(LISTS[0], "a list");
    const alice = objects.as(users.alice).client(lists);
    during(async () => {
        replace();
    });

    // save, then read what is saved
    await alice.list.update({ scope, id, name: "Renamed" });
    expect((await alice.list.get({ scope, id })).name).toBe("Renamed");
    expect(sent.map(({ phase }) => phase.name)).toEqual(["authorize", "handle"]);
});

test("refuse a request for what a query never offers", async () => {
    // ask the store directly while a handler runs
    const { objects, client, read, during } = await open(true);
    await using _ = objects;
    const answers: Record<string, unknown> = {};
    const requests = {
        "stored column": { table: task.table[TABLE].sqlName, where: { parentId: "list-1" } },
        "unknown column": { table: task.table[TABLE].sqlName, where: { missing: 1 } },
        "nested column": {
            table: task.table[TABLE].sqlName,
            where: { OR: [{ NOT: { parentId: "list-1" } }] },
        },
        "another package": { table: note.table[TABLE].sqlName },
    };
    during(async ({ run }) => {
        for (const [name, query] of Object.entries(requests)) {
            const request = StoreRequest.parse({
                run,
                request: { kind: "findMany", columns: "logged", ...query },
            });
            const answer = await objects.store.handlerHost.answer(client.subject, request);
            answers[name] = "error" in answer ? answer.error.message : answer.result;
        }

        // read the tasks without their sensitive column
        const request = { kind: "findMany", columns: "logged", table: task.table[TABLE].sqlName };
        const logged = await objects.store.handlerHost.answer(
            client.subject,
            StoreRequest.parse({ run, request }),
        );
        answers["logged"] = JSON.stringify(logged).includes("secret");
    });
    await refusal(read());
    expect(answers).toEqual({
        "stored column": "'parentId' is invalid: a column of 'parent', use 'parent' instead",
        "unknown column": "condition is invalid: missing field 'missing'",
        "nested column": "'parentId' is invalid: a column of 'parent', use 'parent' instead",
        "another package": `table '${note.table[TABLE].sqlName}' is forbidden: handlers can only read tables of their installation's types`,
        logged: false,
    });
});

test("refuse an undeclared rollup", async () => {
    // ask the store for a declared rollup and a plain field while a handler runs
    const { objects, client, read, during } = await open(true);
    await using _ = objects;
    const answers: unknown[] = [];
    during(async ({ run }) => {
        for (const name of ["commentCount", "rank"]) {
            const table = task.table[TABLE].sqlName;
            const request = { kind: "rollups", table, names: [name], ids: [TASKS[2]] };
            const answer = await objects.store.handlerHost.answer(
                client.subject,
                StoreRequest.parse({ run, request }),
            );
            answers.push("error" in answer ? answer.error.message : answer.result);
        }
    });
    await read();
    expect(answers).toEqual([
        [{ commentCount: 2 }],
        "rollup 'rank' of 'task' is invalid: not declared by the type",
    ]);
});
