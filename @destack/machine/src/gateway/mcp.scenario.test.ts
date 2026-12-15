import { Caller, type Authentication } from "@destack/access";
import installationPackage from "@destack/installation/package";
import { MCP_PATH, MCP_PROTECTED_RESOURCE_PATH, MCP_READONLY_PATH } from "@destack/mcp/http";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestSpace } from "../test/index.ts";

test("serve RFC 9728 metadata, 401 challenge, and authenticated MCP calls on a space gateway", async () => {
    // open a space and its gateway
    const fixture = await TestSpace.open();
    const space = await fixture.space;
    const gateway = await space.gateway();
    const origin = "https://home--alice.destack.space";

    // fetch RFC 9728 protected resource metadata without authentication
    const metadataResponse = await gateway.serve(
        new Request(`${origin}${MCP_PROTECTED_RESOURCE_PATH}`),
    );
    const metadata = schema
        .looseObject({
            resource: schema.string(),
            authorization_servers: schema.array(schema.string()),
        })
        .parse(await metadataResponse.json());

    // unauthenticated POST /mcp returns 401 with resource_metadata challenge
    const unauthenticated = await gateway.serve(
        new Request(`${origin}${MCP_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
    );

    // authenticated POST /mcp lists the live space objects (including job and installation)
    const now = fixture.machine.clock.now();
    const authentication: Authentication = {
        caller: Caller.of(fixture.owner.subject),
        credential: {
            kind: "session",
            id: "fixture",
            audience: installationPackage.id,
            verifiedAt: now,
            expiresAt: now + 60_000,
        },
    };
    const voucher = async () => authentication;
    const objectsResponse = await gateway.serve(
        new Request(`${origin}${MCP_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "objects", arguments: {} },
            }),
        }),
        voucher,
    );
    const objects = new Set(
        schema
            .looseObject({
                result: schema.looseObject({
                    structuredContent: schema.looseObject({
                        objects: schema.array(schema.looseObject({ name: schema.string() })),
                    }),
                }),
            })
            .parse(await objectsResponse.json())
            .result.structuredContent.objects.map((entry) => entry.name),
    );

    // read-only endpoint hides `call` and initialize returns live object instructions
    const readOnlyToolsResponse = await gateway.serve(
        new Request(`${origin}${MCP_READONLY_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
        }),
        voucher,
    );
    const readOnlyTools = schema
        .looseObject({
            result: schema.looseObject({
                tools: schema.array(schema.looseObject({ name: schema.string() })),
            }),
        })
        .parse(await readOnlyToolsResponse.json())
        .result.tools.map((tool) => tool.name);

    expect([
        metadataResponse.status,
        metadata.resource,
        metadata.authorization_servers,
        unauthenticated.status,
        unauthenticated.headers.get("www-authenticate"),
        objectsResponse.status,
        objects.has("installation"),
        objects.has("job"),
        readOnlyTools.includes("call"),
    ]).toEqual([
        200,
        `${origin}${MCP_PATH}`,
        [space.universe.issuer],
        401,
        `Bearer resource_metadata="${origin}${MCP_PROTECTED_RESOURCE_PATH}"`,
        200,
        true,
        true,
        false,
    ]);
});
