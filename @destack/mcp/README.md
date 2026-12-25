# @destack/mcp

Expose Destack spaces and installed objects over the Model Context Protocol (Streamable HTTP and stdio).

## Overview

`@destack/mcp` is Destack's Model Context Protocol server, like an MCP SDK derived directly from a space's live `ObjectStore` declarations.
You wrap a space's `ObjectStore` in `SpaceMcpBackend` and `McpServer`, and agents discover and call every installed object with no MCP-specific code in apps.

1. **Server**: expose spaces, objects, methods and `destack://` resources with `McpServer` and `SpaceMcpBackend`.
2. **Streamable HTTP**: serve `POST /mcp`, `OPTIONS` preflight, Origin checks and RFC 9728 metadata with `StreamableHttp`.
3. **Stdio**: serve local CLI agents over newline-delimited JSON-RPC with `StdioTransport`.

For example, this is how you serve a space's live `ObjectStore` over Streamable HTTP with RFC 9728 OAuth metadata.

```ts
import type { AccessContext } from "@destack/access";
import { McpServer, SpaceMcpBackend, type SpaceMcpBackendOptions } from "@destack/mcp";
import { StreamableHttp } from "@destack/mcp/http";
import type { ObjectStore } from "@destack/object/server";

/** Create a Streamable HTTP handler for one space's live object store. */
export function createMcpHandler(
    store: ObjectStore,
    spaceId: string,
    issuer: string,
    { address, person }: Pick<SpaceMcpBackendOptions, "address" | "person">,
    authenticate: (request: Request) => Promise<AccessContext | undefined>,
) {
    return new StreamableHttp({
        authorizationServers: [issuer],
        authenticate: async (request) => {
            // authenticate the caller and bind the space's object store
            const caller = await authenticate(request);
            if (caller === undefined) {
                return undefined;
            }
            const backend = new SpaceMcpBackend({ store, spaceId, caller, address, person });

            return new McpServer(backend);
        },
    });
}
```

## Reference

### Server

`McpServer` serves eight generic tools (`spaces`, `describe`, `search`, `find`, `get`, `query`, `call`, and `destroy` for the methods that remove an object for good, which `call` refuses) and `destack://{space}/{package}/{object}/{id}` resources over any `McpBackend`.
Its `call` takes one call, or several as one change, which `undo` on the first object takes back by the answer's `request`:

```json
{
    "calls": [
        { "as": "launch", "object": "project", "method": "create", "input": { "name": "Launch" } },
        {
            "object": "task",
            "method": "create",
            "input": { "title": "Ship", "project": "$launch", "tags": ["engine"] }
        }
    ]
}
```

`find` filters by the names and words objects are read in, written as `status:todo tags:engine due:<@today` or as `{ "status": "todo", "tags": "engine", "due": { "lt": "@today" } }`.
This lists the tools of a backend.

```ts
import { McpServer, type McpBackend } from "@destack/mcp";

/** List the tools an MCP server advertises to clients. */
export async function listTools(backend: McpBackend) {
    const server = new McpServer(backend);

    return await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
}
```

`SpaceMcpBackend` derives tool schemas and `destack://` resources directly from the live `ObjectStore`, and rejects calls whose `space` argument does not match its space.
It writes and reads objects in titles, handles, days and Markdown, and writes resources as their stored JSON.

```ts excerpt src/server/server.ts
export class McpServer {
    /** Create an MCP server over a Destack backend. */
    constructor(backend: McpBackend, options: McpServerOptions = {});
    /** Handle one parsed JSON-RPC message; returns undefined for notifications. */
    async handle(raw: unknown): Promise<JsonRpcResponse | undefined>;
}
```

`ResourceUri.parse` parses `destack://<space>/<package>/<object>/<id>` URIs into their space, package, object, and identifier segments.

```ts excerpt src/server/backend.ts
export const ResourceUri = {
    /** Parse a `destack://<space>/<package>/<object>/<id>` resource URI. */
    parse(uri: string): ResourceUri;
};
```

### Streamable HTTP

`StreamableHttp` handles `POST /mcp`, rejects mismatched loopback `Origin` headers with `403`, answers unauthenticated requests with RFC 9728 `WWW-Authenticate` challenges, and serves `/.well-known/oauth-protected-resource`.

```ts excerpt src/http/http.ts
export class StreamableHttp {
    /** Create a Streamable HTTP handler for `/mcp` and RFC 9728 metadata. */
    constructor(options: StreamableHttpOptions);
    /** Report whether a pathname belongs to the MCP HTTP endpoints. */
    static handles(pathname: string): boolean;
    /** Build an RFC 9728 OAuth Protected Resource Metadata JSON response. */
    static metadata(options: ProtectedResourceMetadataOptions): Response;
    /** Build a 401 response with an RFC 9728 `WWW-Authenticate` Bearer challenge. */
    static challenge(resourceMetadataUrl: string, description?: string): Response;
    /** Serve one HTTP request for `/mcp` or its RFC 9728 protected resource metadata. */
    async fetch(request: Request): Promise<Response>;
}
```

### Stdio

`StdioTransport` reads line-delimited JSON-RPC messages from a byte stream and writes responses through a line sink.

```ts excerpt src/stdio/stdio.ts
export class StdioTransport {
    /** Create a stdio transport writing JSON-RPC responses through `write`. */
    constructor(server: McpServer, write: (line: string) => void | Promise<void>);
    /** Process one newline-delimited input line and write any JSON-RPC response line. */
    async processLine(line: string): Promise<void>;
    /** Read newline-delimited JSON-RPC messages from a byte stream until EOF or abort. */
    async serve(input: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<void>;
    /** Read UTF-8 lines from a byte stream and invoke `onLine` for each line. */
    static async readLines(
        input: ReadableStream<Uint8Array>,
        onLine: (line: string) => void | Promise<void>,
        signal?: AbortSignal,
    ): Promise<void>;
}
```
