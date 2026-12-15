import { type JsonObject, type JsonValue, schema } from "@destack/schema";

/** The package identifier of `@destack/mcp`, used as the token audience for forwarded MCP calls. */
export const MCP_PACKAGE_ID = import.meta.destack.package.id;

/** The latest MCP protocol revision this server negotiates. */
export const MCP_PROTOCOL_VERSION = "2025-11-25";

/** The MCP protocol revisions this server accepts during initialization. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** The standard JSON-RPC 2.0 error codes. */
export const JSON_RPC_ERRORS = {
    parseError: -32700,
    invalidRequest: -32600,
    methodNotFound: -32601,
    invalidParams: -32602,
    internalError: -32603,
} as const;

/** A JSON-RPC 2.0 request identifier. */
export const JsonRpcId = schema.union([schema.string(), schema.number()]);
/** A JSON-RPC 2.0 request identifier. */
export type JsonRpcId = schema.Infer<typeof JsonRpcId>;

/** A JSON-RPC 2.0 request or notification message. */
export const JsonRpcRequest = schema.object({
    /** The protocol version, always 2.0. */
    jsonrpc: schema.literal("2.0"),
    /** The request identifier, absent on notifications. */
    id: JsonRpcId.exactOptional(),
    /** The method name. */
    method: schema.string().min(1),
    /** Optional structured parameters. */
    params: schema.jsonObject().exactOptional(),
});
/** A JSON-RPC 2.0 request or notification message. */
export type JsonRpcRequest = schema.Infer<typeof JsonRpcRequest>;

/** A JSON-RPC 2.0 error payload. */
export interface JsonRpcError {
    /** The numeric JSON-RPC error code. */
    readonly code: number;
    /** The human-readable error message. */
    readonly message: string;
    /** Optional structured error data. */
    readonly data?: JsonValue;
}

/** A JSON-RPC 2.0 response message. */
export interface JsonRpcResponse {
    /** The protocol version, always 2.0. */
    readonly jsonrpc: "2.0";
    /** The request identifier, null on parse errors. */
    readonly id: JsonRpcId | null;
    /** The successful result, mutually exclusive with error. */
    readonly result?: JsonValue;
    /** The failure payload, mutually exclusive with result. */
    readonly error?: JsonRpcError;
}

/** Static behavioral hints on an MCP tool definition. */
export interface McpToolAnnotations {
    /** Whether the tool only reads state without side effects. */
    readonly readOnlyHint?: boolean;
    /** Whether the tool may perform destructive mutations. */
    readonly destructiveHint?: boolean;
    /** Whether repeated identical calls have no additional effect. */
    readonly idempotentHint?: boolean;
    /** Whether the tool interacts with external systems beyond this server. */
    readonly openWorldHint?: boolean;
}

/** An MCP tool definition returned by `tools/list`. */
export interface McpTool {
    /** The unique tool name. */
    readonly name: string;
    /** The concise tool description. */
    readonly description: string;
    /** The JSON Schema of the tool's input object. */
    readonly inputSchema: JsonObject;
    /** Optional behavioral hints for client UX. */
    readonly annotations?: McpToolAnnotations;
}

/** A text content item inside an MCP tool result. */
export interface McpTextContent {
    /** The content kind. */
    readonly type: "text";
    /** The UTF-8 text payload. */
    readonly text: string;
}

/** The result of an MCP `tools/call` invocation. */
export interface McpToolResult {
    /** The content blocks returned to the model. */
    readonly content: readonly McpTextContent[];
    /** Optional structured JSON payload mirroring the text content. */
    readonly structuredContent?: JsonObject;
    /** Whether the tool invocation failed with a domain or validation error. */
    readonly isError?: boolean;
}

/** A readable resource entry returned by `resources/read`. */
export interface McpResourceContent {
    /** The canonical resource URI. */
    readonly uri: string;
    /** The MIME type of the text payload. */
    readonly mimeType: string;
    /** The UTF-8 text payload. */
    readonly text: string;
}

/** A parameterized resource template returned by `resources/templates/list`. */
export interface McpResourceTemplate {
    /** The RFC 6570 URI template. */
    readonly uriTemplate: string;
    /** The human-readable template name. */
    readonly name: string;
    /** A concise description of the matched resources. */
    readonly description: string;
    /** The MIME type returned by matched resources. */
    readonly mimeType: string;
}

/** Identity advertised by an MCP server during `initialize`. */
export interface McpIdentity {
    /** The server implementation name. */
    readonly name: string;
    /** The server implementation version. */
    readonly version: string;
}
