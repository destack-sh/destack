import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { McpProxy } from "./mcp.ts";

/** Minimal JSON-RPC message shape read by the stubbed MCP endpoint. */
const MESSAGE_SCHEMA = schema.looseObject({ id: schema.number().exactOptional() });

test("forward JSON-RPC lines to a space MCP endpoint and ignore notifications", async () => {
    // stub an endpoint returning 202 for notifications and JSON for requests
    const seen: string[] = [];
    const send = async (request: Request) => {
        const body = await request.text();
        seen.push(body);
        const parsed = MESSAGE_SCHEMA.parse(JSON.parse(body));

        return parsed.id === undefined
            ? new Response(null, { status: 202 })
            : Response.json({ jsonrpc: "2.0", id: parsed.id, result: { ok: true } });
    };

    // skip blank lines, drop 202 notifications, and forward requests
    const blank = await McpProxy.forward("   ", "https://home.test/mcp", send);
    const notification = await McpProxy.forward(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        "https://home.test/mcp",
        send,
    );
    const response = await McpProxy.forward(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        "https://home.test/mcp",
        send,
    );

    expect([blank, notification, JSON.parse(response ?? "{}"), seen.length]).toEqual([
        undefined,
        undefined,
        { jsonrpc: "2.0", id: 1, result: { ok: true } },
        2,
    ]);
});
