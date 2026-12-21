import { AccessContext, Caller, principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Package } from "@destack/object";
import { TestObjectStore } from "@destack/object/test";
import { schema } from "@destack/schema";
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
    });
    const server = new McpServer(backend);

    return { served, server };
}

test("list objects, describe, create, find, get, and read resources over MCP", async () => {
    const { served, server } = await openMcp();

    // initialize and list tools
    const initialized = await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
    });
    const listed = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });

    // discover objects and describe task
    const objects = await server.handle({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "objects", arguments: {} },
    });
    const described = await server.handle({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "describe", arguments: { object: "task" } },
    });

    // create a task via call, then find, get, and read it as a resource
    const created = await server.handle({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
            name: "call",
            arguments: { object: "task", verb: "create", input: { title: "Ship MCP" } },
        },
    });
    const createdId = schema
        .looseObject({
            structuredContent: schema.looseObject({
                result: schema.looseObject({ id: schema.string() }),
            }),
        })
        .parse(created?.result).structuredContent.result.id;
    const found = await server.handle({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "find", arguments: { object: "task" } },
    });
    await server.handle({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
            name: "call",
            arguments: { object: "task", verb: "create", input: { title: "Draft notes" } },
        },
    });
    const filtered = await server.handle({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "find", arguments: { object: "task", where: { title: "Ship MCP" } } },
    });
    const resource = await server.handle({
        jsonrpc: "2.0",
        id: 7,
        method: "resources/read",
        params: { uri: `destack://${served.scope}/@example/tasks/task/${createdId}` },
    });

    const tools = schema
        .looseObject({ tools: schema.array(schema.looseObject({ name: schema.string() })) })
        .parse(listed?.result)
        .tools.map((entry) => entry.name);
    const objectNames = schema
        .looseObject({
            structuredContent: schema.looseObject({
                objects: schema.array(schema.looseObject({ name: schema.string() })),
            }),
        })
        .parse(objects?.result)
        .structuredContent.objects.map((entry) => entry.name);
    const verbs = schema
        .looseObject({
            structuredContent: schema.looseObject({
                verbs: schema.array(schema.looseObject({ name: schema.string() })),
            }),
        })
        .parse(described?.result)
        .structuredContent.verbs.map((entry) => entry.name);
    const items = schema
        .looseObject({
            structuredContent: schema.looseObject({
                items: schema.array(schema.looseObject({ title: schema.string() })),
            }),
        })
        .parse(found?.result)
        .structuredContent.items.map((entry) => entry.title);
    const filteredItems = schema
        .looseObject({
            structuredContent: schema.looseObject({
                items: schema.array(schema.looseObject({ title: schema.string() })),
            }),
        })
        .parse(filtered?.result)
        .structuredContent.items.map((entry) => entry.title);
    const resourceText = schema
        .looseObject({ contents: schema.array(schema.looseObject({ text: schema.string() })) })
        .parse(resource?.result).contents[0]?.text;

    const initializedSchema = schema.looseObject({
        protocolVersion: schema.string(),
        instructions: schema.string(),
    });
    const initializedResult = initializedSchema.parse(initialized?.result);
    const readOnlyServer = new McpServer(
        new ObjectStoreBackend({
            store: served.store,
            spaceId: served.scope,
            spaceAddress: "@alice/home",
            caller: AccessContext.of(Caller.of(alice), served.environment.clock.now()),
        }),
        { isReadOnly: true },
    );
    const readOnlyTools = schema
        .looseObject({ tools: schema.array(schema.looseObject({ name: schema.string() })) })
        .parse(
            (await readOnlyServer.handle({ jsonrpc: "2.0", id: 10, method: "tools/list" }))?.result,
        )
        .tools.map((tool) => tool.name);
    const refusedCall = schema.looseObject({ isError: schema.boolean() }).parse(
        (
            await readOnlyServer.handle({
                jsonrpc: "2.0",
                id: 11,
                method: "tools/call",
                params: { name: "call", arguments: { object: "task", verb: "create" } },
            })
        )?.result,
    );

    expect([
        initializedResult.protocolVersion,
        initializedResult.instructions.includes("task ("),
        tools,
        readOnlyTools,
        refusedCall.isError,
        objectNames.includes("task"),
        verbs.includes("create"),
        items,
        filteredItems,
        resourceText !== undefined && resourceText.includes("Ship MCP"),
    ]).toEqual([
        "2025-11-25",
        true,
        ["spaces", "objects", "describe", "search", "find", "get", "query", "call"],
        ["spaces", "objects", "describe", "search", "find", "get", "query"],
        true,
        true,
        true,
        ["Ship MCP"],
        ["Ship MCP"],
        true,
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
