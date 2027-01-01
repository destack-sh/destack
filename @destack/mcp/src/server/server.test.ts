import { AccessContext, Caller, principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import {
    CallSite,
    defineObject,
    field,
    Package,
    presentable,
    RICH_TEXT,
    searchable,
    customizable,
    tagging,
    tracked,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { TestObjectStore } from "@destack/object/test";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { MCP_PATH, MCP_PROTECTED_RESOURCE_PATH, StreamableHttp } from "../http/http.ts";
import { StdioTransport } from "../stdio/stdio.ts";
import { SpaceMcpBackend } from "./backend.ts";
import { McpServer } from "./server.ts";

/** Fixture package metadata for MCP object tests. */
const FIXTURE_PACKAGE = {
    package: {
        id: schema.identifier("package").parse("package-019b1e60-7a00-7000-8000-000000000099"),
        name: "@example/tasks",
        version: "2026.12.0",
    },
};

/** Fixture task object served in the test space. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            owner: field.subject().caller(),
            title: field.string(),
            done: field.boolean().default(false),
        },
        access: {
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                delete: relation("owner"),
            },
            reserved: ["read", "write", "delete"],
        },
        traits: [searchable({ text: ["title"] })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({ fields: ["title"] }),
        update: method.update({ fields: ["title", "done"] }),
        delete: method.delete(),
    }),
    FIXTURE_PACKAGE,
);

/** The permissions of a fixture object: its owner's. */
const access = {
    permissions: { read: relation("owner"), write: relation("owner"), delete: relation("owner") },
    reserved: ["read", "write", "delete"],
} as const;

/** Fixture board that cards are on, found by its title. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: {
            owner: field
                .subject()
                .caller()
                .labeled(t`Owner`),
            title: field.string().labeled(t`Title`),
        },
        access,
        traits: [presentable({ title: "title", properties: ["title"] })],
    },
    (method) => ({ list: method.list(), create: method.create(), delete: method.delete() }),
    FIXTURE_PACKAGE,
);

/** Fixture card with a value of each kind that takes a word. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            owner: field
                .subject()
                .caller()
                .labeled(t`Owner`),
            title: field.string().labeled(t`Title`),
            priority: field
                .integer({ 0: { title: t`No priority` }, 1: { title: t`Urgent` } })
                .default(0)
                .labeled(t`Priority`),
            due: field
                .time()
                .optional()
                .labeled(t`Due`),
            assignee: field
                .reference(principal.user)
                .optional()
                .labeled(t`Assignee`),
            board: field
                .reference(() => board)
                .optional()
                .labeled(t`Board`),
            body: field.text(RICH_TEXT).labeled(t`Body`),
        },
        access,
        attachments: [tagging.attach({ by: "write", label: t`Tags` })],
        traits: [
            customizable(),
            tracked({ by: "read" }),
            presentable({
                title: "title",
                properties: ["priority", "due", "assignee", "board"],
            }),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
    }),
    FIXTURE_PACKAGE,
);

/** The space owner calling through MCP. */
const alice = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000100"),
);

/** Open a test space store with the task object and an MCP server backed by it. */
async function openMcp() {
    const tasksPackage = Package.of(FIXTURE_PACKAGE.package, { objects: [task, board, card] });
    const served = await TestObjectStore.open({
        packages: [tasksPackage, objectPackage],
        owners: [alice],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    const caller = AccessContext.of(Caller.of(alice), served.environment.clock.now());
    const backend = new SpaceMcpBackend({
        store: served.store,
        spaceId: served.scope,
        spaceAddress: "@alice/home",
        caller,
        address: async ({ id }) => (id === alice.id ? "@alice" : undefined),
        person: async (handle) => (handle === "alice" ? alice : undefined),
    });
    const server = new McpServer(backend);

    return { served, server, backend };
}

/** Call a tool, reading its answer as JSON, a refusal failing with its text. */
async function callTool(server: McpServer, name: string, given: JsonObject): Promise<JsonValue> {
    const answer = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: given },
    });
    const { content, isError } = schema
        .object({
            isError: schema.boolean().exactOptional(),
            content: schema.tuple([
                schema.object({ type: schema.literal("text"), text: schema.string() }),
            ]),
        })
        .parse(answer?.result);
    if (isError === true) {
        throw new TypeError(content[0].text);
    }

    return schema.json().parse(JSON.parse(content[0].text));
}

/** List a server's tools by name. */
async function toolNames(server: McpServer): Promise<string[]> {
    const answer = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });

    return schema
        .object({ tools: schema.array(schema.looseObject({ name: schema.string() })) })
        .parse(answer?.result)
        .tools.map(({ name }) => name);
}

/** The tools that only read. */
const READ_TOOLS = ["spaces", "describe", "search", "find", "get", "query"];

test("list tools, those that only read on a read-only server", async () => {
    const { server, backend } = await openMcp();
    const reading = new McpServer(backend, { isReadOnly: true });
    const refused = await reading.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "call", arguments: { object: "task", method: "create" } },
    });

    expect([await toolNames(server), await toolNames(reading), refused?.result]).toEqual([
        [...READ_TOOLS, "call", "destroy"],
        READ_TOOLS,
        {
            isError: true,
            content: [{ type: "text", text: "FORBIDDEN: this MCP endpoint is read-only" }],
        },
    ]);
});

test("describe a space, an object and a method", async () => {
    const { served, server } = await openMcp();
    const initialized = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
    });
    const objects = schema
        .record(schema.string(), schema.array(schema.string()))
        .parse(await callTool(server, "describe", {}));
    const listed = Object.entries(objects).map(([name, types]) => `${name}: ${types.join(", ")}`);

    // list each served type once, under its package
    const instructions =
        "Destack space '@alice/home'. Call 'describe' with an object for its fields and methods, " +
        `and with a method for its input. Objects by package: \n${listed.join("\n")}`;
    expect([initialized?.result, objects["@example/tasks"], Object.values(objects).flat()]).toEqual(
        [
            {
                protocolVersion: "2025-11-25",
                capabilities: {
                    tools: { listChanged: false },
                    resources: { subscribe: false, listChanged: false },
                },
                serverInfo: { name: "destack", version: "0.1.0" },
                instructions,
            },
            ["task", "board", "card"],
            expect.toSatisfy(
                (types: readonly string[]) =>
                    types.toSorted().join() ===
                    served.store.objects
                        .map(({ name }) => name)
                        .toSorted()
                        .join(),
            ),
        ],
    );
    expect(await callTool(server, "describe", { object: "task" })).toMatchInlineSnapshot(`
      {
        "call": [
          "create",
          "update",
          "detach",
          "attach",
          "undo",
        ],
        "destroy": [
          "delete",
        ],
        "fields": {
          "createdAt": "time",
          "createdBy": "subject",
          "done": "boolean",
          "owner": "subject",
          "title": "string",
          "updatedAt": "time",
          "updatedBy": "subject",
        },
        "object": "task",
        "package": "@example/tasks",
        "query": [
          "list",
          "get",
        ],
      }
    `);
    expect(await callTool(server, "describe", { object: "task", method: "create" }))
        .toMatchInlineSnapshot(`
          {
            "input": {
              "labels": {
                "additionalProperties": {
                  "maxLength": 256,
                  "type": "string",
                },
                "propertyNames": {
                  "maxLength": 128,
                  "minLength": 1,
                  "type": "string",
                },
                "type": "object",
              },
              "title": "The title (string, required)",
            },
            "method": "create",
            "object": "task",
            "tool": "call",
          }
        `);
});

test("create, find, filter and read an object", async () => {
    const { served, server } = await openMcp();
    const created: string[] = [];
    for (const title of ["Ship MCP", "Draft notes"]) {
        const input = { object: "task", method: "create", input: { title } };
        const { result } = schema
            .looseObject({ result: schema.looseObject({ id: schema.string() }) })
            .parse(await callTool(server, "call", input));
        created.push(result.id);
    }
    const [id = "", other] = created;
    const resource = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: `destack://${served.scope}/@example/tasks/task/${id}` },
    });
    const stored = await served.store.query(
        AccessContext.of(Caller.of(alice), served.environment.clock.now()),
        task.call("get", { ...task.in(served.scope), id }),
        CallSite.client,
    );

    // answer in the words people use, and give the stored row as the resource
    const ship = { id, title: "Ship MCP", owner: "@alice", done: false };
    const draft = { id: other, title: "Draft notes", owner: "@alice", done: false };
    expect([
        await callTool(server, "find", { object: "task" }),
        await callTool(server, "search", { query: "notes" }),
        await callTool(server, "find", { object: "task", where: { title: "Ship MCP" } }),
        await callTool(server, "get", { object: "task", id }),
        await callTool(server, "get", { object: "task", id: task.address.write({ id }) }),
        resource?.result,
    ]).toEqual([
        { cursor: null, items: [ship, draft] },
        {
            text: "notes",
            isCorrected: false,
            hits: [{ object: "task", id: other, title: "Draft notes", done: false }],
        },
        { cursor: null, items: [ship] },
        ship,
        ship,
        {
            contents: [
                {
                    uri: `destack://${served.scope}/@example/tasks/task/${id}`,
                    mimeType: "application/json",
                    text: JSON.stringify(stored),
                },
            ],
        },
    ]);
});

test("write an object in the words it reads as", async () => {
    // create a card on a board, each value as a word
    const { server } = await openMcp();
    const write = async (object: string, method: string, input: JsonObject, id?: string) =>
        schema.looseObject({ result: schema.json() }).parse(
            await callTool(server, "call", {
                object,
                method,
                input,
                ...(id === undefined ? {} : { id }),
            }),
        ).result;
    await write("board", "create", { title: "Launch, first week" });
    const created = await write("card", "create", {
        title: "@friday",
        priority: "Urgent",
        due: "2026-10-09",
        assignee: "@alice",
        board: "launch, first week",
        body: "# Plan\n\nShip **MCP** first.",
    });
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);
    const before = await callTool(server, "get", { object: "card", id });

    // change a field and the whole text at once, then a passage of the text
    await write("card", "update", { priority: 0, body: "# Plan\n\nShip **MCP** now." }, id);
    const answers = [
        await write(
            "card",
            "splice",
            {
                field: "body",
                replacements: [
                    { find: "now", text: "*today*" },
                    { find: "**MCP**", text: "it" },
                ],
            },
            id,
        ),
        await write("card", "update", { body: "# Plan\n\nShip it *today*, then rest." }, id),
    ];
    const after = await callTool(server, "get", { object: "card", id: "@friday" });

    const words = {
        id,
        title: "@friday",
        due: "2026-10-09",
        assignee: "@alice",
        board: "Launch, first week",
    };
    expect([before, answers, after]).toEqual([
        { ...words, priority: "Urgent", body: "# Plan\n\nShip **MCP** first." },
        [
            { id, title: "@friday" },
            { id, title: "@friday" },
        ],
        { ...words, priority: "No priority", body: "# Plan\n\nShip it _today_, then rest." },
    ]);
});

test("run several calls as one change", async () => {
    // create a board and two cards on it, then change the first
    const { server } = await openMcp();
    const calls = [
        { as: "launch", object: "board", method: "create", input: { title: "Launch" } },
        {
            as: "ship",
            object: "card",
            method: "create",
            input: { title: "Ship", board: "$launch", body: "" },
        },
        {
            object: "card",
            method: "create",
            input: { title: "Rest", board: "$launch", body: "", priority: "Urgent" },
        },
        { object: "card", method: "update", id: "$ship", input: { due: "2026-10-09" } },
    ];
    const answer = await callTool(server, "call", { calls });
    const written = schema.array(schema.object({ id: schema.string(), title: schema.string() }));
    const { results } = schema.looseObject({ results: written }).parse(answer);
    const find = async (where: JsonObject) =>
        schema
            .looseObject({ items: schema.array(schema.looseObject({ title: schema.string() })) })
            .parse(await callTool(server, "find", { object: "card", where }))
            .items.map(({ title }) => title);

    // answer each, and find the cards by words, lists and operators
    expect([
        results.map(({ title }) => title),
        results[3]?.id === results[1]?.id,
        await find({ board: "launch" }),
        await find({ priority: "Urgent" }),
        await find({ priority: ["Urgent", "No priority"], assignee: null }),
        await find({ due: { gte: "2026-10-09", lt: "2026-10-10" } }),
        await find({ OR: [{ title: "Ship" }, { title: "Rest" }] }),
    ]).toEqual([
        ["Launch", "Ship", "Rest", "Ship"],
        true,
        ["Ship", "Rest"],
        ["Rest"],
        ["Ship", "Rest"],
        ["Ship"],
        ["Ship", "Rest"],
    ]);

    // refuse all when one is refused, writing none
    const refused = callTool(server, "call", {
        calls: [
            { object: "card", method: "create", input: { title: "Lost", body: "" } },
            { object: "card", method: "create", input: { body: "" } },
        ],
    });
    await expect(refused).rejects.toThrow(
        new TypeError(
            "BAD_REQUEST: calls[1]: invalid input: title: invalid input: expected string, received undefined",
        ),
    );
    expect(await find({ title: "Lost" })).toEqual([]);

    // refuse a field the method does not take, naming those it takes
    const unknown = callTool(server, "call", {
        calls: [{ object: "card", method: "create", input: { title: "Lost", mood: "calm" } }],
    });
    await expect(unknown).rejects.toThrow(
        new TypeError(
            "NOT_FOUND: field 'mood' not found: 'create' of 'card' takes " +
                "'title', 'priority', 'due', 'assignee', 'board', 'body', 'tags', 'labels'",
        ),
    );

    // refuse a change of an object given inside the input
    const misplaced = callTool(server, "call", {
        calls: [{ object: "card", method: "update", input: { id: "$ship", body: "Sail" } }],
    });
    await expect(misplaced).rejects.toThrow(
        new TypeError(
            "BAD_REQUEST: method 'update' on 'card' is invalid: takes the object's 'id' beside 'input'",
        ),
    );
});

test("destroy an object for good, refusing to call it", async () => {
    // create a board, then call its delete alone and after another call
    const { server } = await openMcp();
    const create = { object: "board", method: "create", input: { title: "Launch" } };
    await callTool(server, "call", create);
    const remove = { object: "board", method: "delete", id: "Launch" };
    const refusal = (given: JsonObject) =>
        callTool(server, "call", given).then(
            () => "called",
            (error: unknown) => (error instanceof Error ? error.message : "unknown"),
        );
    const boards = async () =>
        schema
            .looseObject({ items: schema.array(schema.looseObject({ title: schema.string() })) })
            .parse(await callTool(server, "find", { object: "board" }))
            .items.map(({ title }) => title);
    const other = { ...create, as: "rest", input: { title: "Rest" } };

    // refuse each by what it removes, writing nothing
    expect([
        await refusal(remove),
        await refusal({ calls: [other, remove] }),
        await refusal({ calls: [other, { ...remove, id: "$rest" }] }),
        await boards(),
    ]).toEqual([
        "BAD_REQUEST: method 'delete' on 'board' is invalid: removes 'Launch' for good, run it with 'destroy'",
        "BAD_REQUEST: calls[1]: method 'delete' on 'board' is invalid: removes 'Launch' for good, run it with 'destroy'",
        "BAD_REQUEST: calls[1]: method 'delete' on 'board' is invalid: removes 'board' for good, run it with 'destroy'",
        ["Launch"],
    ]);

    // describe its tool, and remove the board with it
    const { tool } = schema
        .looseObject({ tool: schema.string() })
        .parse(await callTool(server, "describe", { object: "board", method: "delete" }));
    await callTool(server, tool, remove);
    expect([tool, await boards()]).toEqual(["destroy", []]);

    // refuse to destroy with a method that changes an object
    await callTool(server, "call", create);
    await expect(callTool(server, "destroy", { ...create, id: "Launch" })).rejects.toThrow(
        new TypeError("BAD_REQUEST: method 'create' on 'board' is invalid: run it with 'call'"),
    );
});

test("list revisions and undo one", async () => {
    // create a card and retitle it
    const { server } = await openMcp();
    const Written = schema.looseObject({
        results: schema.array(schema.looseObject({ id: schema.string() })),
    });
    const created = Written.parse(
        await callTool(server, "call", {
            calls: [{ object: "card", method: "create", input: { title: "Ship", body: "" } }],
        }),
    );
    const id = created.results[0]?.id ?? "";
    await callTool(server, "call", {
        object: "card",
        method: "update",
        id,
        input: { title: "Launch" },
    });

    // list the changes of cards, and of tasks
    const revisions = async (type: string) =>
        schema
            .looseObject({
                items: schema.array(
                    schema.looseObject({ id: schema.string(), kind: schema.string() }),
                ),
            })
            .parse(
                await callTool(server, "find", {
                    object: "revision",
                    where: { parent: { packageId: card.package.id, type } },
                }),
            ).items;
    const listed = await revisions("card");
    const others = await revisions("task");

    // undo the edit
    const edited = listed.find(({ kind }) => kind === "update");
    await callTool(server, "call", {
        object: "card",
        method: "revert",
        id,
        input: { of: edited?.id ?? "" },
    });
    const { items } = schema
        .looseObject({ items: schema.array(schema.looseObject({ title: schema.string() })) })
        .parse(await callTool(server, "find", { object: "card" }));
    expect({
        kinds: listed.map(({ kind }) => kind),
        others,
        titles: items.map(({ title }) => title),
    }).toEqual({ kinds: ["create", "update"], others: [], titles: ["Ship"] });
});

test("read and revert a card at a version", async () => {
    // create a card and retitle it
    const { server } = await openMcp();
    const Written = schema.looseObject({
        results: schema.array(schema.looseObject({ id: schema.string() })),
    });
    const created = Written.parse(
        await callTool(server, "call", {
            calls: [{ object: "card", method: "create", input: { title: "Ship", body: "Soon" } }],
        }),
    );
    const id = created.results[0]?.id ?? "";
    await callTool(server, "call", {
        object: "card",
        method: "update",
        id,
        input: { title: "Launch", body: "Later" },
    });
    const found = await callTool(server, "find", { object: "revision" });
    const { items } = schema
        .looseObject({
            items: schema.array(
                schema.looseObject({
                    id: schema.string(),
                    kind: schema.string(),
                }),
            ),
        })
        .parse(found);
    const first = items.find(({ kind }) => kind === "create");
    const at = first?.id ?? "";

    // read the card as its creation left it, alone and in a list
    const read = async (version: JsonObject) =>
        await callTool(server, "get", { object: "card", id, ...version });
    const list = await callTool(server, "find", { object: "card", at });
    expect([await read({ at }), list, await read({})]).toEqual([
        { id, title: "Ship", priority: "No priority", body: "Soon" },
        { items: [{ id, title: "Ship", priority: "No priority" }], cursor: null },
        { id, title: "Launch", priority: "No priority", body: "Later" },
    ]);

    // revert the card to the version
    await callTool(server, "call", {
        object: "card",
        method: "revert",
        id,
        input: { at },
    });
    expect(await read({})).toEqual({
        id,
        title: "Ship",
        priority: "No priority",
        body: "Soon",
    });
});

test("write and find tags and custom properties by name, and undo a change", async () => {
    // add a tag and a property to cards, then a card with both
    const { server } = await openMcp();
    const cost = {
        of: card.typeReference,
        key: "cost",
        name: "Cost",
        field: [{ builder: "number", arguments: [] }],
    };
    await callTool(server, "call", {
        calls: [
            { object: "tag", method: "create", input: { name: "engine" } },
            { object: "property", method: "create", input: cost },
        ],
    });
    const { request, results, messages } = schema
        .object({
            request: schema.string(),
            results: schema.array(schema.looseObject({ id: schema.string() })),
            messages: schema.array(schema.string()),
        })
        .parse(
            await callTool(server, "call", {
                calls: [
                    {
                        object: "card",
                        method: "create",
                        input: {
                            title: "Ship",
                            body: "",
                            tags: ["engine"],
                            properties: { Cost: 12 },
                        },
                    },
                    { object: "card", method: "create", input: { title: "Rest", body: "" } },
                ],
            }),
        );
    expect(messages).toEqual(["“Ship” created", "“Rest” created"]);
    const find = async (where: string | JsonObject) =>
        schema
            .looseObject({ items: schema.array(schema.jsonObject()) })
            .parse(await callTool(server, "find", { object: "card", where }))
            .items.map(({ title, tags, properties }) => ({ title, tags, properties }));

    // find it by each, as it reads
    const ship = { title: "Ship", tags: ["engine"], properties: { Cost: 12 } };
    expect([
        await find({ tags: "engine" }),
        await find({ properties: { Cost: { gt: 10 } } }),
        await find({ properties: { Cost: { gt: 20 } } }),
        (await find({ tags: null })).map(({ title }) => title),
        (await find({ tags: { ne: "engine" } })).map(({ title }) => title),
        await find({ tags: { isNotNull: true } }),
        await find("tags:engine cost > 10"),
        (await find("not tags:engine")).map(({ title }) => title),
    ]).toEqual([[ship], [ship], [], ["Rest"], ["Rest"], [ship], [ship], ["Rest"]]);

    // undo the change that created both
    const [first] = results;
    await callTool(server, "call", {
        object: "card",
        method: "undo",
        id: first?.id ?? "",
        input: { request },
    });
    expect(await find({})).toEqual([]);
});

test("refuse a word that finds nothing or several objects", async () => {
    // create two boards of one title
    const { server } = await openMcp();
    const create = (object: string, input: JsonObject) =>
        server.handle({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "call", arguments: { object, method: "create", input } },
        });
    const boards = await Promise.all(
        ["Launch", "launch"].map(async (title) => {
            const input = { object: "board", method: "create", input: { title } };

            return schema
                .looseObject({ result: schema.looseObject({ id: schema.string() }) })
                .parse(await callTool(server, "call", input)).result.id;
        }),
    );
    const refused = await Promise.all(
        [{ board: "Home" }, { board: "Launch" }, { assignee: "@bob" }, { priority: "Soon" }].map(
            async (input) => (await create("card", { title: "Ship", body: "", ...input }))?.result,
        ),
    );

    // name the word, with what it takes
    const texts = [
        "NOT_FOUND: board 'Home' not found",
        `BAD_REQUEST: board 'Launch' is invalid: '${boards.join("', '")}' have this title`,
        "NOT_FOUND: person '@bob' not found",
        "BAD_REQUEST: option 'priority' is invalid: takes 'no-priority', 'urgent'",
    ];
    expect(refused).toEqual(
        texts.map((text) => ({ isError: true, content: [{ type: "text", text }] })),
    );
});

test("add a field to those shown, and refuse an unknown one", async () => {
    const { server } = await openMcp();
    const input = { object: "task", method: "create", input: { title: "Ship MCP" } };
    const { result } = schema
        .looseObject({ result: schema.object({ id: schema.string(), title: schema.string() }) })
        .parse(await callTool(server, "call", input));
    const refused = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "find", arguments: { object: "task", fields: ["color"] } },
    });

    // write the time, and list the fields the type has
    const text =
        "NOT_FOUND: field 'color' not found: " +
        "'task' has 'createdBy', 'updatedBy', 'owner', 'title', 'done', 'createdAt', 'updatedAt'";
    expect([
        await callTool(server, "get", { object: "task", id: result.id, fields: ["createdAt"] }),
        refused?.result,
    ]).toEqual([
        {
            ...result,
            owner: "@alice",
            done: false,
            createdAt: "2026-10-01",
        },
        { isError: true, content: [{ type: "text", text }] },
    ]);
});

test("refuse a tool's invalid input", async () => {
    const { server } = await openMcp();
    const refused = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search", arguments: { text: "milk" } },
    });

    // name the missing field and the unknown one
    const text =
        "BAD_REQUEST: invalid input: query: invalid input: expected string, received undefined; " +
        'unrecognized key: "text"';
    expect(refused?.result).toEqual({ isError: true, content: [{ type: "text", text }] });
});

test("serve Streamable HTTP, RFC 9728 metadata, 401 challenge, and stdio transport", async () => {
    const { server } = await openMcp();
    const http = new StreamableHttp({
        authorizationServers: ["https://destack.app"],
        authenticate: async (request) =>
            request.headers.get("authorization") === "Bearer valid" ? server : undefined,
    });

    // serve RFC 9728 metadata without authentication
    const metadataResponse = await http.fetch(
        new Request(`https://destack.app${MCP_PROTECTED_RESOURCE_PATH}`),
    );
    const metadata = schema
        .looseObject({
            resource: schema.string(),
            authorization_servers: schema.array(schema.string()),
        })
        .parse(await metadataResponse.json());

    // return 401 with resource_metadata challenge when unauthenticated
    const unauthenticated = await http.fetch(
        new Request(`https://destack.app${MCP_PATH}`, {
            method: "POST",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
    );

    // answer authenticated POST /mcp, reject DNS-rebinding Origin on loopback, and handle stdio
    const authenticated = await http.fetch(
        new Request(`https://destack.app${MCP_PATH}`, {
            method: "POST",
            headers: { authorization: "Bearer valid", "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
    );
    const rebinding = await http.fetch(
        new Request(`http://localhost:8787${MCP_PATH}`, {
            method: "POST",
            headers: {
                origin: "https://evil.example",
                authorization: "Bearer valid",
                "content-type": "application/json",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
    );
    const wrongSpace = await server.handle({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "describe", arguments: { space: "@other/space" } },
    });
    const lines: string[] = [];
    const stdio = new StdioTransport(server, (line) => {
        lines.push(line);
    });
    await stdio.processLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }));

    expect([
        metadata.resource,
        metadata.authorization_servers,
        unauthenticated.status,
        unauthenticated.headers.get("www-authenticate"),
        authenticated.status,
        rebinding.status,
        schema.looseObject({ isError: schema.boolean() }).parse(wrongSpace?.result).isError,
        JSON.parse(lines[0] ?? "{}"),
    ]).toEqual([
        "https://destack.app/mcp",
        ["https://destack.app"],
        401,
        `Bearer resource_metadata="https://destack.app${MCP_PROTECTED_RESOURCE_PATH}"`,
        200,
        403,
        true,
        { jsonrpc: "2.0", id: 2, result: {} },
    ]);
});
