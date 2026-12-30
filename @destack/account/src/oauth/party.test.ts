import { expect, refusal, test } from "@destack/test";
import { UniverseOrigin } from "../address/address.ts";
import { DEVICE_CODE, EMAIL_CODE, OAuthClient } from "./party.ts";

/** Test universe origin for OAuth client resolution tests. */
const UNIVERSE = UniverseOrigin.of({
    origin: "https://universe.destack.app",
    domains: {
        home: "destack.app",
        space: "destack.space",
        machine: "destack.machine",
        site: "destack.site",
    },
});

/** Minimal database stub for tests that resolve CIMD documents before querying applications. */
const EMPTY_DATABASE: Parameters<typeof OAuthClient.find>[1] = {
    snapshot: () => {
        throw new Error("database snapshot is not available in this test");
    },
    select: () => {
        throw new Error("database select is not available in this test");
    },
};

test("recognise valid public HTTPS Client ID Metadata Document URLs and reject private hosts", () => {
    expect([
        OAuthClient.isMetadataUrl("https://claude.ai/oauth/client.json"),
        OAuthClient.isMetadataUrl("http://claude.ai/oauth/client.json"),
        OAuthClient.isMetadataUrl("https://claude.ai/"),
        OAuthClient.isMetadataUrl("https://claude.ai/oauth/../client.json"),
        OAuthClient.isMetadataUrl("https://user@claude.ai/oauth/client.json"),
        OAuthClient.isMetadataUrl("https://claude.ai/oauth/client.json#frag"),
        OAuthClient.isMetadataUrl("https://127.0.0.1/oauth/client.json"),
        OAuthClient.isMetadataUrl("https://169.254.169.254/latest/meta-data"),
        OAuthClient.isMetadataUrl("https://localhost/oauth/client.json"),
        OAuthClient.isMetadataUrl("https://[::1]/oauth/client.json"),
    ]).toEqual([true, false, false, false, false, false, false, false, false, false]);
});

test("resolve a Client ID Metadata Document and enforce its redirects, grants, and client_id", async () => {
    // serve a valid metadata document and a mismatched one
    const validId = "https://claude.ai/oauth/client.json";
    const mismatchedId = "https://evil.test/oauth/client.json";
    const network = {
        fetch: async (request: Request) => {
            if (request.url === validId) {
                return Response.json({
                    client_id: validId,
                    client_name: "Claude",
                    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
                    grant_types: ["authorization_code", "refresh_token"],
                    token_endpoint_auth_method: "none",
                });
            }
            if (request.url === mismatchedId) {
                return Response.json({
                    client_id: validId,
                    redirect_uris: ["https://evil.test/cb"],
                });
            }

            return new Response(null, { status: 404 });
        },
    };

    // resolve the valid CIMD client and check its redirect, grant, and space MCP resource enforcement
    const party = await OAuthClient.find(validId, EMPTY_DATABASE, UNIVERSE, network);
    party.requireRedirect("https://claude.ai/api/mcp/auth_callback");
    party.requireGrant("authorization_code");
    party.requireResource("https://universe.destack.app/mcp");
    party.requireResource("https://universe.destack.app/mcp/readonly");
    party.requireResource("https://home--alice.destack.space/mcp");
    party.requireResource("https://home--alice.destack.space/mcp/readonly");
    const badResource = await refusal(async () =>
        party.requireResource("https://evil.example/mcp"),
    );
    const badRedirect = await refusal(async () =>
        party.requireRedirect("https://evil.test/callback"),
    );
    const badClientId = await refusal(
        OAuthClient.find(mismatchedId, EMPTY_DATABASE, UNIVERSE, network),
    );

    expect([
        party.name,
        party.registration.kind,
        badResource[1],
        badRedirect[1],
        badClientId[1],
    ]).toEqual(["Claude", "document", "TARGET_INVALID", "REQUEST_INVALID", "CLIENT_INVALID"]);
});

test("refuse an installation's origin a token that outlives its sign-in", async () => {
    // find the client of a Home
    const origin = "https://home--alice.destack.space";
    const party = await OAuthClient.find(origin, EMPTY_DATABASE, UNIVERSE);
    party.requireGrant("authorization_code");
    party.requireScopes(["openid", "profile"]);

    // ask to renew, and for each other way to a token
    const grants = ["refresh_token", DEVICE_CODE, EMAIL_CODE];
    const refused = [
        await refusal(async () => party.requireScopes(["openid", "offline_access"])),
        ...(await Promise.all(
            grants.map((grant) => refusal(async () => party.requireGrant(grant))),
        )),
    ];
    expect([party.registration.kind, ...refused.map((each) => each[1])]).toEqual([
        "installation",
        "SCOPE_INVALID",
        "CLIENT_INVALID",
        "CLIENT_INVALID",
        "CLIENT_INVALID",
    ]);
});
