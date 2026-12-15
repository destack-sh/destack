import { JSON_RPC_ERRORS, MCP_PROTOCOL_VERSION } from "../protocol/protocol.ts";
import type { McpServer } from "../server/server.ts";

/** The HTTP path where a Destack machine serves its MCP Streamable HTTP endpoint. */
export const MCP_PATH = "/mcp";

/** The HTTP path for the read-only MCP Streamable HTTP endpoint. */
export const MCP_READONLY_PATH = "/mcp/readonly";

/** The well-known path for RFC 9728 OAuth Protected Resource Metadata. */
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";

/** The well-known path scoped specifically to the `/mcp` resource (RFC 9728 3.1). */
export const MCP_PROTECTED_RESOURCE_PATH = `${PROTECTED_RESOURCE_PATH}${MCP_PATH}`;

/** The well-known path scoped specifically to the `/mcp/readonly` resource (RFC 9728 3.1). */
export const MCP_READONLY_PROTECTED_RESOURCE_PATH = `${PROTECTED_RESOURCE_PATH}${MCP_READONLY_PATH}`;

/** Loopback hostnames protected against DNS rebinding on browser `Origin` headers. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Fields of an RFC 9728 OAuth 2.0 Protected Resource Metadata document. */
export interface ProtectedResourceMetadataOptions {
    /** The canonical resource identifier URL (for example `https://destack.app/mcp`). */
    readonly resource: string;
    /** The OAuth 2.1 authorization server issuer URLs protecting this resource. */
    readonly authorizationServers: readonly string[];
    /** Optional OAuth scopes supported by this resource. */
    readonly scopes?: readonly string[];
}

/** Context passed to `StreamableHttpOptions.authenticate` for one incoming request. */
export interface StreamableHttpContext {
    /** Whether the caller targeted `/mcp/readonly`. */
    readonly isReadOnly: boolean;
}

/** Options for handling MCP Streamable HTTP requests. */
export interface StreamableHttpOptions {
    /** Build an authenticated `McpServer` for one request, or undefined when unauthenticated. */
    readonly authenticate: (
        request: Request,
        context: StreamableHttpContext,
    ) => Promise<McpServer | undefined>;
    /** The OAuth authorization server issuer URLs advertised in RFC 9728 metadata. */
    readonly authorizationServers: readonly string[];
    /** Optional OAuth scopes advertised in RFC 9728 metadata. */
    readonly scopes?: readonly string[];
    /** Optional browser origins allowed to call `/mcp` directly. */
    readonly allowedOrigins?: readonly string[];
}

/** Stateless MCP Streamable HTTP endpoint (`POST /mcp`) and RFC 9728 metadata. */
export class StreamableHttp {
    /** The authentication and OAuth metadata configuration. */
    readonly #options: StreamableHttpOptions;

    /** Create a Streamable HTTP handler for `/mcp` and RFC 9728 metadata. */
    constructor(options: StreamableHttpOptions) {
        this.#options = options;
    }

    /** Report whether a pathname belongs to the MCP HTTP endpoints. */
    static handles(pathname: string): boolean {
        return (
            pathname === MCP_PATH ||
            pathname === MCP_READONLY_PATH ||
            pathname === PROTECTED_RESOURCE_PATH ||
            pathname === MCP_PROTECTED_RESOURCE_PATH ||
            pathname === MCP_READONLY_PROTECTED_RESOURCE_PATH
        );
    }

    /** Build an RFC 9728 OAuth Protected Resource Metadata JSON response. */
    static metadata(options: ProtectedResourceMetadataOptions): Response {
        const document = {
            resource: options.resource,
            authorization_servers: [...options.authorizationServers],
            bearer_methods_supported: ["header"],
            ...(options.scopes === undefined ? {} : { scopes_supported: [...options.scopes] }),
        };

        return Response.json(document, {
            headers: { "cache-control": "public, max-age=300" },
        });
    }

    /** Build a 401 response with an RFC 9728 `WWW-Authenticate` Bearer challenge. */
    static challenge(resourceMetadataUrl: string, description?: string): Response {
        const challenge =
            description === undefined
                ? `Bearer resource_metadata="${resourceMetadataUrl}"`
                : `Bearer resource_metadata="${resourceMetadataUrl}", error="invalid_token", error_description="${description.replace(/"/gu, "'")}"`;

        return new Response(null, {
            status: 401,
            headers: { "www-authenticate": challenge, "cache-control": "no-store" },
        });
    }

    /** Serve one HTTP request for `/mcp` or its RFC 9728 protected resource metadata. */
    async fetch(request: Request): Promise<Response> {
        // serve RFC 9728 protected resource metadata without authentication
        const url = new URL(request.url);
        if (
            url.pathname === PROTECTED_RESOURCE_PATH ||
            url.pathname === MCP_PROTECTED_RESOURCE_PATH ||
            url.pathname === MCP_READONLY_PROTECTED_RESOURCE_PATH
        ) {
            const targetPath =
                url.pathname === MCP_READONLY_PROTECTED_RESOURCE_PATH
                    ? MCP_READONLY_PATH
                    : MCP_PATH;

            return StreamableHttp.metadata({
                resource: `${url.origin}${targetPath}`,
                authorizationServers: this.#options.authorizationServers,
                ...(this.#options.scopes === undefined ? {} : { scopes: this.#options.scopes }),
            });
        }

        // validate Origin header to prevent DNS rebinding on loopback and enforce allowed origins
        const origin = request.headers.get("origin");
        if (origin !== null && !this.#isAllowedOrigin(origin, url)) {
            return new Response(null, { status: 403 });
        }

        // answer CORS preflight, stateless GET (405), and stateless DELETE (200)
        if (request.method === "OPTIONS") {
            return new Response(null, {
                status: 204,
                headers: {
                    ...(origin === null ? {} : { "access-control-allow-origin": origin }),
                    "access-control-allow-methods": "POST, DELETE, OPTIONS",
                    "access-control-allow-headers":
                        "authorization, content-type, mcp-protocol-version, accept",
                },
            });
        } else if (request.method === "GET") {
            return new Response(null, { status: 405, headers: { allow: "POST, DELETE" } });
        } else if (request.method === "DELETE") {
            return new Response(null, { status: 200 });
        } else if (request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "POST, DELETE" } });
        }

        // authenticate the caller, returning an RFC 9728 challenge when absent
        const isReadOnly = url.pathname === MCP_READONLY_PATH;
        const metadataPath = isReadOnly
            ? MCP_READONLY_PROTECTED_RESOURCE_PATH
            : MCP_PROTECTED_RESOURCE_PATH;
        const metadataUrl = `${url.origin}${metadataPath}`;
        const server = await this.#options.authenticate(request, { isReadOnly });
        if (server === undefined) {
            return StreamableHttp.challenge(metadataUrl);
        }

        // parse the JSON-RPC body
        let payload: unknown;
        try {
            payload = await request.json();
        } catch {
            return Response.json(
                {
                    jsonrpc: "2.0",
                    id: null,
                    error: { code: JSON_RPC_ERRORS.parseError, message: "invalid JSON body" },
                },
                { status: 400, headers: { "cache-control": "no-store" } },
            );
        }

        // dispatch one request (or notification) and return JSON or 202 Accepted
        const response = await server.handle(payload);
        if (response === undefined) {
            return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
        }

        return Response.json(response, {
            headers: {
                "cache-control": "no-store",
                "mcp-protocol-version": MCP_PROTOCOL_VERSION,
                ...(origin === null ? {} : { "access-control-allow-origin": origin }),
            },
        });
    }

    /** Report whether a browser `Origin` header is permitted for this endpoint. */
    #isAllowedOrigin(origin: string, url: URL): boolean {
        if (this.#options.allowedOrigins !== undefined) {
            return origin === url.origin || this.#options.allowedOrigins.includes(origin);
        }
        const host = url.hostname.toLowerCase();
        const isLoopback = LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");

        return !isLoopback || origin === url.origin;
    }
}
