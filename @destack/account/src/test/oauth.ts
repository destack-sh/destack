import { PackageId } from "@destack/package";
import { type JsonValue, present, schema } from "@destack/schema";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { UniverseOrigin } from "../address/index.ts";
import accountPackage from "../package.ts";
import { ISSUER, type TestAccount } from "./account.ts";
import type { TestPerson } from "./person.ts";
import { ANY_STRING } from "./fixture.ts";

/** A second in milliseconds, the resolution Better Auth stores token times at. */
export const SECOND = 1000;

/** The page the application receives codes at. */
export const REDIRECT = "https://notes.test/callback";

/** The loopback redirect a device's new client receives its code at. */
export const LOOPBACK = "http://127.0.0.1:53682/callback";

/** The account package as an OAuth resource, the audience of a device's tokens. */
export const ACCOUNT_RESOURCE = PackageId.resource(accountPackage.id);

/** The device authorization grant (RFC 8628). */
export const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";

/** How long the provider's access tokens for registered clients last, in seconds. */
export const ACCESS_SECONDS = 600;

/** How long a device's new client's access tokens for a package last, in seconds. */
export const PACKAGE_SECONDS = TOKEN_LIFETIME_MILLISECONDS / 1000;

/** The claims of an ID token the account package sets, without Better Auth's times and hashes. */
export const IdToken = schema
    .object({
        /** The issuer. */
        iss: schema.string(),
        /** The user. */
        sub: schema.string(),
        /** The client. */
        aud: schema.string(),
        /** The nonce the client sent. */
        nonce: schema.string().exactOptional(),
    })
    .strip();

/** The session a browser's cookie holds. */
export const BrowserSession = schema.looseObject({
    /** The session. */
    session: schema.looseObject({
        /** The session's identifier. */
        id: schema.string(),
    }),
});

/** The provider metadata the account package declares (OpenID Connect Discovery). */
export const Discovery = schema
    .object({
        /** The issuer. */
        issuer: schema.string(),
        /** The authorization endpoint. */
        authorization_endpoint: schema.string(),
        /** The token endpoint. */
        token_endpoint: schema.string(),
        /** The user info endpoint. */
        userinfo_endpoint: schema.string(),
        /** The published signing keys. */
        jwks_uri: schema.string(),
        /** The device authorization endpoint. */
        device_authorization_endpoint: schema.string(),
        /** The grant types the server accepts. */
        grant_types_supported: schema.array(schema.string()),
        /** The PKCE challenge methods the server accepts. */
        code_challenge_methods_supported: schema.array(schema.string()),
        /** The claims the server can issue. */
        claims_supported: schema.array(schema.string()),
        /** The domains the universe serves beside its origin's. */
        domains: UniverseOrigin.schema.shape.domains,
        /** The universe's identifier. */
        universe: schema.identifier("universe"),
    })
    .strip();

/** Send a request to the provider as another application does: a form post or a read. */
export function provider(
    fixture: TestAccount,
    path: string,
    form?: Record<string, string>,
    headers: Record<string, string> = {},
): Promise<Response> {
    return fixture.fetch(
        new Request(`${ISSUER}${path}`, {
            method: form === undefined ? "GET" : "POST",
            headers:
                form === undefined
                    ? headers
                    : { ...headers, "content-type": "application/x-www-form-urlencoded" },
            ...(form === undefined ? {} : { body: new URLSearchParams(form) }),
        }),
    );
}

/** Read a response as its status and JSON body. */
export async function answered(response: Response): Promise<readonly [number, JsonValue]> {
    return [response.status, await response.json()];
}

/** Build the answer of the provider that refuses a request. */
export function rejected(error: string, description: string, status = 400) {
    return [status, { error, error_description: description }];
}

/** Write the tokens the provider issues for scopes and seconds, secrets as any strings. */
export function issued(
    scope: string,
    seconds: number,
    extra: { readonly refresh?: boolean; readonly id?: boolean } = {},
) {
    return {
        token_type: "Bearer",
        access_token: ANY_STRING,
        expires_in: seconds,
        scope,
        ...(extra.refresh === true ? { refresh_token: ANY_STRING } : {}),
        ...(extra.id === true ? { id_token: ANY_STRING } : {}),
    };
}

/** Register a public client of a person returning to the application's page. */
export function registerNotes(person: TestPerson) {
    return person.client(accountPackage).application.create({
        scope: person.id,
        name: "Notes",
        redirectUris: [REDIRECT],
        tokenEndpointAuthMethod: "none",
        grantTypes: ["authorization_code", "refresh_token"],
    });
}

/** Read the authorization code a redirect location carries. */
export function codeOf(location: string): string {
    return present(new URL(location).searchParams.get("code"), "the authorization code");
}
