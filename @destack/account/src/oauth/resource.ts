import { PackageId } from "@destack/package";
import {
    LOOPBACK_DOMAIN,
    SpaceAddress,
    SpaceOrigin,
    type UniverseOrigin,
} from "../address/address.ts";
import accountPackage from "../package.ts";
import { OAuthError } from "../authentication/token.ts";

/** The HTTP path of the MCP endpoint that only reads. */
const MCP_READONLY_PATH = "/mcp/readonly";

/** The HTTP paths of a universe's or space's MCP Streamable HTTP endpoints. */
const MCP_ENDPOINT_PATHS: ReadonlySet<string> = new Set(["/mcp", MCP_READONLY_PATH]);

/** The packages and MCP endpoints the token endpoint issues tokens for (RFC 8707). */
export const TokenResource = {
    /** Read the package of a resource identifier, absent for any other identifier. */
    package(identifier: string): PackageId | undefined {
        // take the identifier's last segment as the package when its resource is the identifier
        const id = PackageId.safeParse(identifier.slice(identifier.lastIndexOf(":") + 1));

        return id.success && PackageId.resource(id.data) === identifier ? id.data : undefined;
    },

    /** Report whether a resource URL addresses a universe or space MCP endpoint. */
    isMcpEndpoint(identifier: string, universe: UniverseOrigin): boolean {
        // require `/mcp` or `/mcp/readonly` with no query or fragment under this universe or its spaces
        const url = URL.parse(identifier);
        if (
            url === null ||
            !MCP_ENDPOINT_PATHS.has(url.pathname) ||
            url.search !== "" ||
            url.hash !== ""
        ) {
            return false;
        }

        return url.origin === universe.origin || spaceOf(url, universe) !== undefined;
    },

    /** Read the address of the space whose MCP endpoint a resource is, absent for any other. */
    space(identifier: string, universe: UniverseOrigin): SpaceAddress | undefined {
        const origin = TokenResource.isMcpEndpoint(identifier, universe)
            ? spaceOf(new URL(identifier), universe)
            : undefined;

        return origin === undefined ? undefined : SpaceAddress.parse(SpaceAddress.of(origin));
    },

    /** Report whether a resource is an MCP endpoint that only reads. */
    isReadOnly(identifier: string): boolean {
        return URL.parse(identifier)?.pathname === MCP_READONLY_PATH;
    },

    /** Read the package a resource asks tokens for, the account package without one or for MCP. */
    audience(identifier: string | undefined, universe?: UniverseOrigin): PackageId {
        // ask for the account package without a resource or for an MCP endpoint
        if (
            identifier === undefined ||
            (universe !== undefined && TokenResource.isMcpEndpoint(identifier, universe))
        ) {
            return accountPackage.id;
        }

        // refuse a resource of no package
        const audience = TokenResource.package(identifier);
        if (audience === undefined) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${identifier}' is invalid: missing package`,
            );
        }

        return audience;
    },
};

/** Read the space a URL's origin is, in the universe or on a loopback machine. */
function spaceOf(url: URL, universe: UniverseOrigin): SpaceOrigin | undefined {
    // read a space below the universe's domain
    if (universe.url(url.hostname) === url.origin) {
        return SpaceOrigin.parse(url.hostname, universe.domains.space);
    }

    // read a space on a loopback machine
    return url.protocol === "http:" ? SpaceOrigin.parse(url.hostname, LOOPBACK_DOMAIN) : undefined;
}
