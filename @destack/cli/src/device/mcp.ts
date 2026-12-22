import { JSON_RPC_ERRORS } from "@destack/mcp";
import { MCP_PATH, MCP_READONLY_PATH } from "@destack/mcp/http";
import { StdioTransport } from "@destack/mcp/stdio";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";

/** Serve the Model Context Protocol over stdio for the active Destack space. */
export const mcpCommand: CommandBody = {
    options: {
        "read-only": {
            type: "boolean",
            description: "Connect to the space's read-only MCP endpoint",
        },
    },
    async run(call, context) {
        // forward newline-delimited JSON-RPC messages from stdin to the space's /mcp endpoint
        const isReadOnly = call.options["read-only"] === true;
        const { endpoint, send } = await McpProxy.locate(context, isReadOnly);
        const { stdin, stdout } = context.environment.process;
        await StdioTransport.readLines(stdin.readable, async (line) => {
            const reply = await McpProxy.forward(line, endpoint, send);
            if (reply !== undefined) {
                await stdout.write(`${reply}\n`);
            }
        });
    },
};

/** Forward stdio JSON-RPC lines to a space's Streamable HTTP `/mcp` endpoint. */
export const McpProxy = {
    /** Locate the active space's `/mcp` endpoint, with a fetch signed in to it. */
    async locate(
        context: CommandContext,
        isReadOnly: boolean,
    ): Promise<{
        readonly endpoint: string;
        readonly send: (request: Request) => Promise<Response>;
    }> {
        // resolve the space's machine in parallel with the session
        const spaceId = await context.requireSpace();
        const [located, session, { PlacementEndpoint }, { default: installationPackage }] =
            await Promise.all([
                context.place(spaceId),
                context.session(),
                context.module(() => import("@destack/account/object")),
                context.module(() => import("@destack/installation/package")),
            ]);
        const { url } = PlacementEndpoint.host(located);

        return {
            endpoint: `${url}${isReadOnly ? MCP_READONLY_PATH : MCP_PATH}`,
            send: session.fetch(installationPackage.id, { partition: spaceId }),
        };
    },

    /** Forward one JSON-RPC line to a space's `/mcp` endpoint, returning any response line. */
    async forward(
        line: string,
        endpoint: string,
        send: (request: Request) => Promise<Response>,
    ): Promise<string | undefined> {
        // ignore blank lines
        const trimmed = line.trim();
        if (trimmed.length === 0) {
            return undefined;
        }

        // post the JSON-RPC payload to the space's Streamable HTTP endpoint
        const response = await send(
            new Request(endpoint, {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: trimmed,
            }),
        );
        if (response.status === 202) {
            return undefined;
        }
        const text = await response.text();
        if (!response.ok) {
            return JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: {
                    code: JSON_RPC_ERRORS.internalError,
                    message: `endpoint answered '${response.status}': ${text}`,
                },
            });
        }

        return text;
    },
};
