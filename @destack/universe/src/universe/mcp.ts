import { type AccessContext, principal } from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { ACCESS_TOKEN_TYPE } from "@destack/account/oauth";
import { Directory, type Issuer } from "@destack/account/client";
import { account, space } from "@destack/account/object";
import type { Environment } from "@destack/environment";
import {
    MCP_PACKAGE_ID,
    type McpBackend,
    type McpCallInput,
    type McpFindInput,
    type McpGetInput,
    type McpObject,
    type McpObjectDetail,
    type McpResourceContent,
    type McpSearchInput,
    type McpSpace,
    ResourceUri,
} from "@destack/mcp";
import { MCP_PATH, MCP_READONLY_PATH } from "@destack/mcp/http";
import { CallSite, EVERY_SCOPE, SpaceMount } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type Identifier, type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { UniverseError } from "../error/error.ts";

/** Minimal account row shape read when listing a caller's spaces. */
const ACCOUNT_LIST = schema.looseObject({
    items: schema.array(schema.looseObject({ id: schema.string(), handle: schema.string() })),
});

/** Minimal space row shape read when listing a caller's spaces. */
const SPACE_LIST = schema.looseObject({
    items: schema.array(
        schema.looseObject({
            id: schema.string(),
            name: schema.string(),
            scope: schema.identifier("account"),
        }),
    ),
});

/** Minimal JSON-RPC response shape returned by a space's `/mcp` endpoint. */
const RPC_REPLY = schema.looseObject({
    result: schema.json().exactOptional(),
    error: schema.looseObject({ message: schema.string() }).exactOptional(),
});

/** Minimal MCP `tools/call` result shape returned by a space's `/mcp` endpoint. */
const TOOL_REPLY = schema.looseObject({
    isError: schema.boolean().exactOptional(),
    content: schema.array(schema.looseObject({ text: schema.string() })).exactOptional(),
    structuredContent: schema.jsonObject().exactOptional(),
});

/** Minimal MCP `resources/read` result shape returned by a space's `/mcp` endpoint. */
const RESOURCE_REPLY = schema.looseObject({
    contents: schema.array(
        schema.looseObject({
            uri: schema.string(),
            mimeType: schema.string(),
            text: schema.string(),
        }),
    ),
});

/** Options for a `UniverseMcpBackend` routing MCP calls across a caller's spaces. */
export interface UniverseMcpBackendOptions {
    /** The universe's object store (accounts, spaces, directory). */
    readonly store: Pick<ObjectStore, "query" | "database" | "environment">;
    /** The universe's issuer client used for RFC 8693 token exchange into spaces. */
    readonly exchanger: Issuer;
    /** The HTTP transport used to call placed space machines. */
    readonly send: Environment["network"]["fetch"];
    /** The authenticated caller acting through MCP. */
    readonly caller: AccessContext;
    /** The caller's presented Bearer token, exchanged per target space. */
    readonly token: string;
    /** Whether calls are narrowed to `/mcp/readonly` and read-only tokens. */
    readonly isReadOnly: boolean;
}

/** An `McpBackend` served at a universe origin, routing space calls to each space's machine. */
export class UniverseMcpBackend implements McpBackend {
    /** The universe's object store. */
    readonly #store: UniverseMcpBackendOptions["store"];
    /** The RFC 8693 token exchanger. */
    readonly #exchanger: Issuer;
    /** The HTTP transport for reaching placed space machines. */
    readonly #send: Environment["network"]["fetch"];
    /** The authenticated caller. */
    readonly #caller: AccessContext;
    /** The caller's Bearer token presented to the universe. */
    readonly #token: string;
    /** Whether this backend serves the read-only MCP endpoint. */
    readonly #isReadOnly: boolean;

    /** Create a universe-level MCP backend for one authenticated caller. */
    constructor(options: UniverseMcpBackendOptions) {
        // store the universe store, exchanger, transport, caller, token, and read-only flag
        this.#store = options.store;
        this.#exchanger = options.exchanger;
        this.#send = options.send;
        this.#caller = options.caller;
        this.#token = options.token;
        this.#isReadOnly = options.isReadOnly;
    }

    /** Generate live instructions listing the caller's spaces. */
    async instructions(): Promise<string> {
        const accessible = await this.spaces();
        const listing =
            accessible.length === 0 ? "none" : accessible.map((entry) => entry.address).join(", ");

        return `Destack universe MCP. Accessible spaces: ${listing}. Pass 'space' (e.g. '${accessible[0]?.address ?? "@handle/home"}') or omit it for your default space. Call 'objects' and 'describe' before 'query' or 'call'.`;
    }

    /** List the spaces the caller can open. */
    async spaces(): Promise<readonly McpSpace[]> {
        // read the spaces the person can open
        if (!principal.user.is(this.#caller.subject)) {
            return [];
        }
        const spaces = SPACE_LIST.parse(
            await this.#store.query(
                this.#caller,
                space.call("list", {
                    ...space.in(EVERY_SCOPE),
                    permission: "read",
                }),
                CallSite.client,
            ),
        );

        // read their accounts' handles
        const owners = [...new Set(spaces.items.map((row) => row.scope))];
        const accounts = ACCOUNT_LIST.parse(
            await this.#store.query(
                this.#caller,
                account.call("list", {
                    ...account.in(EVERY_SCOPE),
                    where: { id: { in: owners } },
                }),
                CallSite.client,
            ),
        );
        const handles = new Map(accounts.items.map((row) => [row.id, row.handle]));

        // write each space's address
        return spaces.items.map((row) => ({
            id: row.id,
            address: SpaceAddress.of({
                handle: present(handles.get(row.scope), `the handle of account '${row.scope}'`),
                space: row.name,
            }),
        }));
    }

    /** List installed objects in the target space. */
    async objects(targetSpace?: string): Promise<readonly McpObject[]> {
        const structured = await this.#forwardTool("objects", {}, targetSpace);

        return schema
            .looseObject({
                objects: schema.array(
                    schema.object({
                        name: schema.string(),
                        plural: schema.string(),
                        package: schema.string(),
                        verbs: schema.array(schema.string()),
                    }),
                ),
            })
            .parse(structured).objects;
    }

    /** Describe one object type in the target space. */
    async describe(object: string, targetSpace?: string): Promise<McpObjectDetail> {
        const structured = await this.#forwardTool("describe", { object }, targetSpace);

        return schema
            .object({
                name: schema.string(),
                plural: schema.string(),
                package: schema.string(),
                fields: schema.array(
                    schema.object({ name: schema.string(), kind: schema.string() }),
                ),
                verbs: schema.array(
                    schema.object({
                        name: schema.string(),
                        mutates: schema.boolean(),
                        inputSchema: schema.jsonObject(),
                    }),
                ),
            })
            .parse(structured);
    }

    /** Find rows of an object type in the target space. */
    async find(input: McpFindInput): Promise<JsonObject> {
        const argumentsObject: Record<string, JsonValue> = {
            object: input.object,
            ...(input.where === undefined ? {} : { where: input.where }),
            ...(input.order === undefined ? {} : { order: input.order }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
        };

        return await this.#forwardTool("find", argumentsObject, input.space);
    }

    /** Search across indexed objects in the target space. */
    async search(input: McpSearchInput): Promise<JsonObject> {
        const argumentsObject: JsonObject = {
            query: input.query,
            ...(input.types === undefined ? {} : { types: [...input.types] }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
            ...(input.typos === undefined ? {} : { typos: input.typos }),
            ...(input.creator === undefined ? {} : { creator: input.creator }),
            ...(input.parent === undefined ? {} : { parent: input.parent }),
            ...(input.updatedAfter === undefined ? {} : { updatedAfter: input.updatedAfter }),
            ...(input.updatedBefore === undefined ? {} : { updatedBefore: input.updatedBefore }),
            ...(input.includeArchived === undefined
                ? {}
                : { includeArchived: input.includeArchived }),
            ...(input.includeDeleted === undefined ? {} : { includeDeleted: input.includeDeleted }),
            ...(input.facets === undefined ? {} : { facets: input.facets }),
        };

        return await this.#forwardTool("search", argumentsObject, input.space);
    }

    /** Get one object by identifier in the target space. */
    async get(input: McpGetInput): Promise<JsonObject> {
        return await this.#forwardTool("get", { object: input.object, id: input.id }, input.space);
    }

    /** Run a read-only object method in the target space. */
    async query(input: McpCallInput): Promise<JsonValue> {
        const structured = await this.#forwardTool(
            "query",
            {
                object: input.object,
                verb: input.verb,
                ...(input.id === undefined ? {} : { id: input.id }),
                ...(input.input === undefined ? {} : { input: input.input }),
            },
            input.space,
        );

        return structured["result"] ?? null;
    }

    /** Run a mutating object method in the target space. */
    async call(input: McpCallInput): Promise<JsonValue> {
        const structured = await this.#forwardTool(
            "call",
            {
                object: input.object,
                verb: input.verb,
                ...(input.id === undefined ? {} : { id: input.id }),
                ...(input.input === undefined ? {} : { input: input.input }),
            },
            input.space,
        );

        return structured["result"] ?? null;
    }

    /** Read one `destack://<space>/<package>/<object>/<id>` resource from its space's machine. */
    async readResource(uri: string): Promise<McpResourceContent> {
        // parse the resource URI and forward resources/read to the space's machine
        const parsed = ResourceUri.parse(uri);
        const result = await this.#forwardRpc("resources/read", { uri }, parsed.space);
        const [content] = RESOURCE_REPLY.parse(result).contents;
        if (content === undefined) {
            throw UniverseError.of("RESOURCE_NOT_FOUND", `resource '${uri}' not found`);
        }

        return content;
    }

    /** Forward a `tools/call` invocation to the target space's `/mcp` endpoint. */
    async #forwardTool(
        name: string,
        toolArguments: JsonObject,
        targetSpace: string | undefined,
    ): Promise<JsonObject> {
        // invoke tools/call over JSON-RPC and unwrap tool errors into call errors
        const raw = await this.#forwardRpc(
            "tools/call",
            { name, arguments: toolArguments },
            targetSpace,
        );
        const reply = TOOL_REPLY.parse(raw);
        if (reply.isError === true) {
            const detail = reply.content?.[0]?.text ?? "tool call failed";
            throw UniverseError.of("MCP_CALL_INVALID", `tool '${name}' is invalid: ${detail}`);
        }

        return reply.structuredContent ?? {};
    }

    /** Forward one JSON-RPC call to the target space's placed machine using token exchange. */
    async #forwardRpc(
        method: string,
        parameters: JsonObject,
        targetSpace: string | undefined,
    ): Promise<JsonValue> {
        // resolve the space, locate its machine, and exchange a space-bound token
        const spaceId = await this.#resolveSpace(targetSpace);
        const directory = new Directory(this.#store.database.snapshot());
        const now = this.#store.environment.clock.now();
        const placed = await directory.locate(spaceId, now);
        const exchanged = await this.#exchanger.exchange(
            { token: this.#token, type: ACCESS_TOKEN_TYPE },
            MCP_PACKAGE_ID,
            { partition: spaceId, ...(this.#isReadOnly ? { access: "read" } : {}) },
        );

        // send the JSON-RPC call to the space's Streamable HTTP endpoint
        const mcpPath = this.#isReadOnly ? MCP_READONLY_PATH : MCP_PATH;
        const endpoint = `${SpaceMount.url(placed.url, spaceId)}${mcpPath}`;
        const response = await this.#send(
            new Request(endpoint, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    accept: "application/json",
                    authorization: `Bearer ${exchanged.accessToken}`,
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: parameters }),
            }),
        );
        if (!response.ok) {
            throw UniverseError.of(
                "MCP_ENDPOINT_UNREACHABLE",
                `could not reach space MCP endpoint '${endpoint}': status ${response.status}`,
            );
        }
        const reply = RPC_REPLY.parse(await response.json());
        if (reply.error !== undefined) {
            throw UniverseError.of(
                "MCP_CALL_INVALID",
                `MCP method '${method}' is invalid: ${reply.error.message}`,
            );
        }

        return reply.result ?? null;
    }

    /** Resolve an optional space address or identifier to its space identifier. */
    async #resolveSpace(targetSpace: string | undefined): Promise<Identifier<"space">> {
        // default to the caller's first accessible space when omitted
        if (targetSpace === undefined) {
            const [first] = await this.spaces();
            if (first === undefined) {
                throw UniverseError.of("SPACE_NOT_FOUND", "accessible space not found");
            }

            return space.identifier(first.id);
        }

        // accept a raw space identifier or resolve a `@handle/space` address
        if (space.identifies(targetSpace)) {
            return space.identifier(targetSpace);
        }
        const found = await new Directory(this.#store.database.snapshot()).find(space, targetSpace);
        if (found === undefined) {
            throw UniverseError.of("SPACE_NOT_FOUND", `space '${targetSpace}' not found`);
        }

        return found.id;
    }
}
