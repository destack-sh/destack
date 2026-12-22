import { AccessContext, Caller, principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { CallSite, defineObject, field, Package, searchable } from "@destack/object";
import { TestObjectStore } from "@destack/object/test";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { MCP_PATH, MCP_PROTECTED_RESOURCE_PATH, StreamableHttp } from "../http/http.ts";
import { StdioTransport } from "../stdio/stdio.ts";
import { ObjectStoreBackend } from "./backend.ts";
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

/** The space owner calling through MCP. */
const alice = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000100"),
);

/** Open a test space store with the task object and an MCP server backed by it. */
async function openMcp() {
    const tasksPackage = Package.of(FIXTURE_PACKAGE.package, { objects: [task] });
    const served = await TestObjectStore.open({
        packages: [tasksPackage],
        owners: [alice],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    const caller = AccessContext.of(Caller.of(alice), served.environment.clock.now());
    const backend = new ObjectStoreBackend({
        store: served.store,
        spaceId: served.scope,
        spaceAddress: "@alice/home",
        caller,
        address: async ({ id }) => (id === alice.id ? "@alice" : undefined),
    });
    const server = new McpServer(backend);

    return { served, server, backend };
}

/** Call a tool, reading its answer as JSON. */
async function callTool(server: McpServer, name: string, given: JsonObject): Promise<JsonValue> {
    const answer = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: given },
    });
    const { content } = schema
        .object({
            content: schema.tuple([
                schema.object({ type: schema.literal("text"), text: schema.string() }),
            ]),
        })
        .parse(answer?.result);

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
const READ_TOOLS = ["spaces", "objects", "describe", "search", "find", "get", "query"];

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
        [...READ_TOOLS, "call"],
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
        .parse(await callTool(server, "objects", {}));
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
            ["task"],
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
          "delete",
          "detach",
          "attach",
          "undo",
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
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "additionalProperties": false,
          "properties": {
            "id": {
              "pattern": "^task-[0-9a-f]{8}-[0-9a-f]{4}-[78][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
              "type": "string",
            },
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
            "spaceId": {
              "minLength": 1,
              "type": "string",
            },
            "title": {
              "type": "string",
            },
          },
          "required": [
            "spaceId",
            "title",
          ],
          "type": "object",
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
            .object({ result: schema.looseObject({ id: schema.string() }) })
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

test("add a field to those shown, and refuse an unknown one", async () => {
    const { server } = await openMcp();
    const input = { object: "task", method: "create", input: { title: "Ship MCP" } };
    const { result } = schema
        .object({ result: schema.object({ id: schema.string(), title: schema.string() }) })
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
        params: { name: "objects", arguments: { space: "@other/space" } },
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
