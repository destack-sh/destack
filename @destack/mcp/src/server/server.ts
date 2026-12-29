import { PermissionReference } from "@destack/access";
import { Failure } from "@destack/error";
import { refuseInput, VersionId } from "@destack/object";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import {
    JSON_RPC_ERRORS,
    type JsonRpcId,
    JsonRpcRequest,
    type JsonRpcResponse,
    MCP_PROTOCOL_VERSION,
    type McpIdentity,
    type McpResourceTemplate,
    type McpTool,
    type McpToolResult,
    SUPPORTED_PROTOCOL_VERSIONS,
} from "../protocol/protocol.ts";
import type { McpBackend, McpChangeResult } from "./backend.ts";

/** Default identity advertised during MCP initialization. */
const DEFAULT_IDENTITY: McpIdentity = { name: "destack", version: "0.1.0" };

/** The most calls of one change, as each row it writes stays locked until all are written. */
const MAX_CALLS = 100;

/** The input of a reading tool that adds fields to those it shows. */
const FIELDS_INPUT = {
    type: "array",
    items: { type: "string" },
    description: "Fields to add to those shown (optional), as 'describe' lists them.",
} as const;

/** The fixed generic toolset exposed by every Destack MCP server. */
export const MCP_TOOLS: readonly McpTool[] = [
    {
        name: "spaces",
        description: "List Destack spaces you can access.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "describe",
        description:
            "List a space's object types by package, or describe one: its fields and methods, or the input of one method.",
        inputSchema: {
            type: "object",
            properties: {
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                method: { type: "string", description: "Method to describe (optional)." },
                space: { type: "string", description: "Space address or identifier (optional)." },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "search",
        description:
            "Search across all searchable and presentable objects in a space (titles, properties, and rich-text bodies).",
        inputSchema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: "Search text, or empty string for recently updated objects.",
                },
                space: { type: "string", description: "Space address or identifier (optional)." },
                types: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional object names to narrow the search to.",
                },
                limit: { type: "integer", minimum: 1, maximum: 200 },
                typos: { type: "string", enum: ["correct", "keep"] },
                creator: { type: "string", description: "Optional creator subject identifier." },
                parent: { type: "string", description: "Optional parent object identifier." },
                updatedAfter: { type: "integer", description: "Minimum updatedAt epoch ms." },
                updatedBefore: { type: "integer", description: "Maximum updatedAt epoch ms." },
                includeArchived: { type: "boolean" },
                includeDeleted: { type: "boolean" },
                facets: { type: "boolean", description: "Return hit counts grouped by facet." },
            },
            required: ["query"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "find",
        description:
            "Find objects of a type in a space with optional filter, order, and limit. Rows show their id, title and main properties that have a value.",
        inputSchema: {
            type: "object",
            properties: {
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                space: { type: "string", description: "Space address or identifier (optional)." },
                where: {
                    type: ["string", "object"],
                    description:
                        'Optional filter by the fields and tags rows show, written as "status:todo tags:engine due:<@today" or as JSON, such as {"status": "todo", "due": {"lt": "@today"}}. A list matches any of its values.',
                },
                at: {
                    type: "string",
                    description:
                        "Identifier of a revision or a checkpoint, to read the objects as they were.",
                },
                order: { description: "Optional sort order." },
                limit: { type: "integer", minimum: 1, maximum: 200 },
                fields: FIELDS_INPUT,
            },
            required: ["object"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "get",
        description:
            "Read one object by its identifier or human-readable key, with its texts as Markdown. Read its 'destack://' resource for the exact stored values.",
        inputSchema: {
            type: "object",
            properties: {
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                id: { type: "string", description: "Object identifier or key." },
                at: {
                    type: "string",
                    description:
                        "Identifier of a revision or a checkpoint of the object, to read it as it was.",
                },
                fields: FIELDS_INPUT,
                space: { type: "string", description: "Space address or identifier (optional)." },
            },
            required: ["object", "id"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "query",
        description: "Run a read-only object query method.",
        inputSchema: {
            type: "object",
            properties: {
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                method: { type: "string", description: "Read-only method name." },
                id: { type: "string", description: "Target object identifier (optional)." },
                space: { type: "string", description: "Space address or identifier (optional)." },
                input: { type: "object", description: "Method input fields." },
            },
            required: ["object", "method"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "call",
        description:
            "Run a mutating object method (create, update, move to the trash, or custom action). Inputs take the words objects are read in: titles, @handles, days such as @friday, and Markdown. Pass 'calls' to run several as one change, all or none; a call named with 'as': 'a' is '$a' in later ones. 'undo' on the first object takes the whole change back by its 'request'.",
        inputSchema: {
            type: "object",
            properties: {
                calls: {
                    type: "array",
                    description:
                        "Several calls, each with the fields of one call and 'as', instead of one.",
                    items: { type: "object" },
                },
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                method: { type: "string", description: "Mutating method name." },
                id: { type: "string", description: "Target object identifier (optional)." },
                space: { type: "string", description: "Space address or identifier (optional)." },
                input: { type: "object", description: "Method input fields." },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    {
        name: "destroy",
        description:
            "Run a method that removes an object for good, one 'describe' lists under 'destroy'. Nothing brings it back: ask the person first, with the object's title.",
        inputSchema: {
            type: "object",
            properties: {
                object: {
                    type: "string",
                    description: "Object name, optionally qualified as <package>:<object>.",
                },
                method: { type: "string", description: "Method name." },
                id: { type: "string", description: "Object identifier or key." },
                space: { type: "string", description: "Space address or identifier (optional)." },
                input: { type: "object", description: "Method input fields." },
            },
            required: ["object", "method", "id"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
];

/** The URI templates advertised by `resources/templates/list`. */
const RESOURCE_TEMPLATES: readonly McpResourceTemplate[] = [
    {
        uriTemplate: "destack://{space}/{package}/{object}/{id}",
        name: "Destack object",
        description: "Read any object in a Destack space by its package, object name, and id.",
        mimeType: "application/json",
    },
];

/** Input schema for `tools/call` parameters. */
const ToolCallParameters = schema.object({
    name: schema.string().min(1),
    arguments: schema.jsonObject().exactOptional(),
});

/** Input schema for `resources/read` parameters. */
const ResourceReadParameters = schema.object({
    uri: schema.string().min(1),
});

/** Input schema for `describe` tool input. */
const DescribeInput = schema.object({
    object: schema.string().min(1).exactOptional(),
    method: schema.string().min(1).exactOptional(),
    space: schema.string().min(1).exactOptional(),
});

/** Input schema for `search` tool input. */
const SearchInput = schema.object({
    query: schema.string(),
    space: schema.string().min(1).exactOptional(),
    types: schema.array(schema.string().min(1)).exactOptional(),
    limit: schema.number().int().min(1).max(200).exactOptional(),
    typos: schema.enum(["correct", "keep"]).exactOptional(),
    creator: schema.string().min(1).exactOptional(),
    parent: schema.string().min(1).exactOptional(),
    updatedAfter: schema.number().int().exactOptional(),
    updatedBefore: schema.number().int().exactOptional(),
    includeArchived: schema.boolean().exactOptional(),
    includeDeleted: schema.boolean().exactOptional(),
    facets: schema.boolean().exactOptional(),
});

/** Input schema for `find` tool input. */
const FindInput = schema.object({
    object: schema.string().min(1),
    space: schema.string().min(1).exactOptional(),
    where: schema.union([schema.string(), schema.jsonObject()]).exactOptional(),
    at: VersionId.exactOptional(),
    order: schema.json().exactOptional(),
    limit: schema.number().int().min(1).max(200).exactOptional(),
    fields: schema.array(schema.string().min(1)).exactOptional(),
});

/** Input schema for `get` tool input. */
const GetInput = schema.object({
    object: schema.string().min(1),
    id: schema.string().min(1),
    at: VersionId.exactOptional(),
    fields: schema.array(schema.string().min(1)).exactOptional(),
    space: schema.string().min(1).exactOptional(),
});

/** Input schema for `query`, `call` and `destroy` tool input. */
const CallInput = schema.object({
    object: schema.string().min(1),
    method: schema.string().min(1),
    id: schema.string().min(1).exactOptional(),
    space: schema.string().min(1).exactOptional(),
    input: schema.jsonObject().exactOptional(),
});

/** Input schema for `call` tool input: one call, or several as one change. */
const CallsInput = schema.union([
    schema.object({
        space: schema.string().exactOptional(),
        calls: schema
            .array(
                CallInput.omit({ space: true }).extend({
                    as: schema.string().min(1).exactOptional(),
                }),
            )
            .min(1)
            .max(MAX_CALLS),
    }),
    CallInput,
]);

/** Options for configuring an `McpServer`. */
export interface McpServerOptions {
    /** The identity advertised during `initialize`. */
    readonly identity?: McpIdentity;
    /** Whether the tools that write are hidden and refused. */
    readonly isReadOnly?: boolean;
    /** Optional instructions override injected into `initialize`. */
    readonly instructions?: string;
}

/** Transport-agnostic MCP JSON-RPC server backed by a Destack `McpBackend`. */
export class McpServer {
    /** The backend serving object reads, mutations, and resources. */
    readonly #backend: McpBackend;
    /** The identity advertised during `initialize`. */
    readonly #identity: McpIdentity;
    /** Whether the tools that write are hidden and refused. */
    readonly #isReadOnly: boolean;
    /** Optional static instructions override for `initialize`. */
    readonly #instructions: string | undefined;

    /** Create an MCP server over a Destack backend. */
    constructor(backend: McpBackend, options: McpServerOptions = {}) {
        // bind the backend, identity, read-only flag, and instructions
        this.#backend = backend;
        this.#identity = options.identity ?? DEFAULT_IDENTITY;
        this.#isReadOnly = options.isReadOnly ?? false;
        this.#instructions = options.instructions;
    }

    /** Handle one parsed JSON-RPC message; returns undefined for notifications. */
    async handle(raw: unknown): Promise<JsonRpcResponse | undefined> {
        // parse the JSON-RPC envelope
        const parsed = JsonRpcRequest.safeParse(raw);
        if (!parsed.success) {
            return errorResponse(null, JSON_RPC_ERRORS.invalidRequest, "invalid JSON-RPC request");
        }
        const request = parsed.data;

        // accept notifications without returning a response
        if (request.id === undefined) {
            return undefined;
        }

        // dispatch the MCP method and wrap unexpected failures
        try {
            const result = await this.#dispatch(request.method, request.params ?? {});

            return { jsonrpc: "2.0", id: request.id, result };
        } catch (error) {
            if (error instanceof RpcMethodError) {
                return errorResponse(request.id, error.code, error.message);
            }
            const failure = Failure.of(error);

            return errorResponse(request.id, JSON_RPC_ERRORS.internalError, failure.message);
        }
    }

    /** Dispatch one MCP JSON-RPC method by name. */
    async #dispatch(method: string, parameters: JsonObject): Promise<JsonValue> {
        // negotiate protocol version and advertise capabilities
        if (method === "initialize") {
            const requested =
                typeof parameters["protocolVersion"] === "string"
                    ? parameters["protocolVersion"]
                    : undefined;
            const protocolVersion =
                requested !== undefined &&
                SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === requested)
                    ? requested
                    : MCP_PROTOCOL_VERSION;

            const instructions = this.#instructions ?? (await this.#backend.instructions?.());

            return {
                protocolVersion,
                capabilities: {
                    tools: { listChanged: false },
                    resources: { subscribe: false, listChanged: false },
                },
                serverInfo: { name: this.#identity.name, version: this.#identity.version },
                ...(instructions === undefined ? {} : { instructions }),
            };
        }
        // answer liveness pings
        else if (method === "ping") {
            return {};
        }
        // list the fixed generic Destack tools, those that only read in read-only mode
        else if (method === "tools/list") {
            const tools = this.#isReadOnly
                ? MCP_TOOLS.filter((tool) => tool.annotations?.readOnlyHint === true)
                : MCP_TOOLS;

            return { tools: tools.map((tool) => toolToJson(tool)) };
        }
        // invoke one generic tool and return its text content
        else if (method === "tools/call") {
            const call = ToolCallParameters.safeParse(parameters);
            if (!call.success) {
                throw new RpcMethodError(
                    JSON_RPC_ERRORS.invalidParams,
                    "invalid tools/call parameters",
                );
            }

            return toolResultToJson(
                await this.#callTool(call.data.name, call.data.arguments ?? {}),
            );
        }
        // list static resources (empty; objects are addressed via templates)
        else if (method === "resources/list") {
            return { resources: [] };
        }
        // advertise the Destack object resource template
        else if (method === "resources/templates/list") {
            return {
                resourceTemplates: RESOURCE_TEMPLATES.map((template) => ({
                    uriTemplate: template.uriTemplate,
                    name: template.name,
                    description: template.description,
                    mimeType: template.mimeType,
                })),
            };
        }
        // read one object resource by its destack:// URI
        else if (method === "resources/read") {
            const read = ResourceReadParameters.safeParse(parameters);
            if (!read.success) {
                throw new RpcMethodError(
                    JSON_RPC_ERRORS.invalidParams,
                    "invalid resources/read parameters",
                );
            }
            const content = await this.#backend.readResource(read.data.uri);

            return {
                contents: [{ uri: content.uri, mimeType: content.mimeType, text: content.text }],
            };
        }
        // refuse unknown methods
        else {
            throw new RpcMethodError(
                JSON_RPC_ERRORS.methodNotFound,
                `method '${method}' not found`,
            );
        }
    }

    /** Invoke one tool by name, returning domain failures as MCP tool errors. */
    async #callTool(name: string, toolInput: JsonObject): Promise<McpToolResult> {
        try {
            // list accessible spaces
            if (name === "spaces") {
                const spaces = await this.#backend.spaces();

                return okResult({
                    spaces: spaces.map((space) => ({ id: space.id, address: space.address })),
                });
            }
            // describe an object or one of its methods
            else if (name === "describe") {
                const parsed = parseInput(DescribeInput, toolInput);

                return okResult(await this.#backend.describe(parsed));
            }
            // search across indexed objects in a space
            else if (name === "search") {
                const parsed = parseInput(SearchInput, toolInput);

                return okResult(await this.#backend.search(parsed));
            }
            // find rows of an object type
            else if (name === "find") {
                const parsed = parseInput(FindInput, toolInput);

                return okResult(await this.#backend.find(parsed));
            }
            // get one object by identifier or key
            else if (name === "get") {
                const parsed = parseInput(GetInput, toolInput);

                return okResult(await this.#backend.get(parsed));
            }
            // run a read-only object query
            else if (name === "query") {
                const parsed = parseInput(CallInput, toolInput);

                return okResult({ result: await this.#backend.query(parsed) });
            }
            // refuse a tool that writes in read-only mode
            else if (this.#isReadOnly && (name === "call" || name === "destroy")) {
                return {
                    isError: true,
                    content: [{ type: "text", text: "FORBIDDEN: this MCP endpoint is read-only" }],
                };
            }
            // run a method that removes an object for good
            else if (name === "destroy") {
                const parsed = parseInput(CallInput, toolInput);

                return oneResult(await this.#backend.destroy(parsed));
            }
            // run a mutating object method
            else if (name === "call") {
                const parsed = parseInput(CallsInput, toolInput);

                // answer several calls by a list
                if ("calls" in parsed) {
                    const { request, results, messages } = await this.#backend.call(parsed);

                    return okResult({ request, results: [...results], messages: [...messages] });
                }

                // answer one call by its result
                const { space, ...call } = parsed;
                const answer = await this.#backend.call({
                    ...(space === undefined ? {} : { space }),
                    calls: [call],
                });

                return oneResult(answer);
            }
            // refuse unknown tool names
            else {
                throw new RpcMethodError(
                    JSON_RPC_ERRORS.methodNotFound,
                    `tool '${name}' not found`,
                );
            }
        } catch (error) {
            if (error instanceof RpcMethodError) {
                throw error;
            }
            const failure = Failure.of(error);
            const text = `${failure.code}: ${failure.message}`;

            // tell how to ask for an object the caller cannot read, once the person agrees
            const unreadable = PermissionReference.unreadable(failure);
            const asking =
                unreadable === undefined
                    ? []
                    : [
                          `ask the person, then request access: call 'create' on 'access-request' with ${JSON.stringify({ object: { packageId: unreadable.packageId, type: unreadable.type, id: unreadable.id } })}`,
                      ];

            return {
                isError: true,
                content: [{ type: "text", text: [text, ...asking].join("\n") }],
            };
        }
    }
}

/** Internal error carrying a specific JSON-RPC error code. */
class RpcMethodError extends Error {
    /** The numeric JSON-RPC error code. */
    readonly code: number;

    /** Create an RPC method error with its JSON-RPC code and message. */
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** Parse a tool's input, refusing it with what each field needs. */
function parseInput<Value>(type: schema.Schema<Value>, input: JsonObject): Value {
    const parsed = type.safeParse(input);
    if (!parsed.success) {
        throw refuseInput(input, parsed.error.issues);
    }

    return parsed.data;
}

/** Build a JSON-RPC 2.0 error response. */
function errorResponse(id: JsonRpcId | null, code: number, message: string): JsonRpcResponse {
    return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Write a JSON object result as one compact text, the content every MCP client reads. */
function okResult(payload: JsonObject): McpToolResult {
    return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/** Answer one call by its result and what it did. */
function oneResult({ request, results, messages }: McpChangeResult): McpToolResult {
    return okResult({ request, result: results[0] ?? null, message: messages[0] ?? null });
}

/** Serialize an MCP tool definition to plain JSON. */
function toolToJson(tool: McpTool): JsonObject {
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations === undefined
            ? {}
            : {
                  annotations: {
                      ...(tool.annotations.readOnlyHint === undefined
                          ? {}
                          : { readOnlyHint: tool.annotations.readOnlyHint }),
                      ...(tool.annotations.destructiveHint === undefined
                          ? {}
                          : { destructiveHint: tool.annotations.destructiveHint }),
                      ...(tool.annotations.idempotentHint === undefined
                          ? {}
                          : { idempotentHint: tool.annotations.idempotentHint }),
                      ...(tool.annotations.openWorldHint === undefined
                          ? {}
                          : { openWorldHint: tool.annotations.openWorldHint }),
                  },
              }),
    };
}

/** Serialize an MCP tool result to plain JSON. */
function toolResultToJson(result: McpToolResult): JsonObject {
    return {
        content: result.content.map((item) => ({ type: item.type, text: item.text })),
        ...(result.isError === undefined ? {} : { isError: result.isError }),
    };
}
