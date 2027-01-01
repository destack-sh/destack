import type { UniverseOrigin } from "../address/address.ts";
import type { DatabaseConnection } from "@destack/db/database";
import { AccessToken } from "@destack/access/token";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import type { Environment } from "@destack/environment";
import { AccessContext, Caller, principal } from "@destack/access";
import type { ObjectStore } from "@destack/object/server";
import { OAuthError, SECOND_MILLISECONDS } from "../authentication/token.ts";
import { RefreshToken } from "../object/refresh-token.ts";
import { client } from "../object/client.ts";
import { User, user } from "../object/user.ts";
import { Session } from "../object/session.ts";
import { AccountError } from "../error/error.ts";
import { TokenEndpoint } from "./token.ts";
import { ClientAuthentication, type OAuthClient } from "./party.ts";

/** The dot-separated segments of a signed JWT: header, payload and signature (RFC 7519 3). */
const JWT_SEGMENTS = 3;

/** What revocation and introspection read tokens with. */
export interface TokenReadOptions {
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The issuer's URL, which every token includes. */
    readonly issuer: string;
    /** The account database with the refresh tokens and consents. */
    readonly database: DatabaseConnection;
    /** The account objects, which revoke refresh tokens. */
    readonly objects: Pick<ObjectStore, "mutate" | "as">;
    /** The clock, the WebCrypto and the randomness of revocations' identifiers. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
}

/** The revocation endpoint: end a client's refresh tokens, and a device's sign-in (RFC 7009). */
export class RevocationEndpoint {
    /** What the endpoint reads tokens with. */
    readonly #options: TokenReadOptions;

    /** Answer revocation requests. */
    constructor(options: TokenReadOptions) {
        this.#options = options;
    }

    /** Revoke a client's refresh token, answering success for an unknown one (RFC 7009 2.2). */
    async fetch(request: Request): Promise<Response> {
        // authenticate the client and read the token
        const { database, objects, environment } = this.#options;
        const body = await TokenEndpoint.form(request);
        const party = await ClientAuthentication.verify(body, request.headers, this.#options);
        const token = body["token"];
        if (token === undefined) {
            throw OAuthError.of("REQUEST_INVALID", "request is invalid: missing token");
        }

        // refuse an access token, which lives its short lifetime out
        if (token.split(".").length === JWT_SEGMENTS) {
            throw OAuthError.of(
                "TOKEN_TYPE_INVALID",
                "token type is invalid: access tokens lapse at their expiry",
            );
        }

        // withdraw the client of a device, which signs out
        const row = await readRefreshToken(token, party, this.#options);
        if (row !== undefined && party.registration.kind === "device") {
            const person = principal.user.reference(Scope.universe.id, row.scope);
            const target = { scope: row.scope, id: client.identifier(party.clientId) };
            await objects.mutate(AccessContext.of(Caller.of(person), environment.clock.now()), {
                id: RequestId.create(environment),
                calls: [client.call("revoke", client.target(target))],
            });
        }
        // revoke the family of another client's refresh token
        else if (row !== undefined) {
            await RefreshToken.revoke(objects, database, row, environment);
        }

        return new Response(null, { status: 200 });
    }
}

/** The introspection endpoint: describe a token to a client (RFC 7662). */
export class IntrospectionEndpoint {
    /** What the endpoint reads tokens with. */
    readonly #options: TokenReadOptions;
    /** The token endpoint, which verifies the access tokens it signed. */
    readonly #tokens: TokenEndpoint;

    /** Answer introspection requests with the access tokens a token endpoint signed. */
    constructor(options: TokenReadOptions, tokens: TokenEndpoint) {
        this.#options = options;
        this.#tokens = tokens;
    }

    /** Describe a token: a refresh token of the client, or an access token the issuer signed. */
    async fetch(request: Request): Promise<Response> {
        // authenticate the client and read the token
        const { issuer } = this.#options;
        const body = await TokenEndpoint.form(request);
        const party = await ClientAuthentication.verify(body, request.headers, this.#options);
        const token = body["token"];
        if (token === undefined) {
            throw OAuthError.of("REQUEST_INVALID", "request is invalid: missing token");
        }

        // describe a live access token by its claims
        if (token.split(".").length === JWT_SEGMENTS) {
            const claims = await this.#tokens.verify(token, undefined).catch((error: unknown) => {
                // pass on a failure other than an invalid token
                if (!OAuthError.is(error, "TOKEN_UNAUTHENTICATED")) {
                    throw error;
                }

                return undefined;
            });

            // describe the asking client's own token alone, while what it rests on stands (RFC 7662 2.2, 4)
            const isOwn = claims !== undefined && claims["client_id"] === party.clientId;
            const isActive = isOwn && (await this.#isActive(claims));

            return Response.json(
                isActive
                    ? { ...claims, active: true, token_type: "access_token" }
                    : { active: false },
            );
        }

        // describe the client's live refresh token
        const row = await readRefreshToken(token, party, this.#options);

        return Response.json(
            row === undefined || row.status !== "live"
                ? { active: false }
                : {
                      active: true,
                      token_type: "refresh_token",
                      client_id: party.clientId,
                      sub: row.scope,
                      scope: row.scopes.join(" "),
                      iss: issuer,
                      exp: Math.floor(row.expiresAt / SECOND_MILLISECONDS),
                  },
        );
    }

    /** Report whether a token's session, else its user and device client, are still active. */
    async #isActive(claims: Readonly<Record<string, unknown>>): Promise<boolean> {
        // read the session a session-bound token rests on, refusing one that ended
        const { database, environment } = this.#options;
        const {
            sub,
            sid,
            client_id: clientId,
        } = AccessToken.pick({ sub: true, sid: true })
            .extend({ client_id: schema.string() })
            .parse(claims);
        if (sid !== undefined) {
            return Session.read(sid, database, environment.clock.now()).then(
                () => true,
                (error: unknown) => {
                    if (!AccountError.is(error, "SESSION_UNAUTHENTICATED")) {
                        throw error;
                    }

                    return false;
                },
            );
        }

        // read the user a client-bound token acts for, and its device client, unrevoked
        const mayUserSignIn = !user.identifies(sub) || (await User.maySignIn(database, sub));
        const isClientActive =
            !client.identifies(clientId) ||
            (await database
                .snapshot()
                .read(client.table)
                .findFirst({
                    where: { id: client.identifier(clientId), revokedAt: { isNull: true } },
                })) !== undefined;

        return mayUserSignIn && isClientActive;
    }
}

/** Read a client's unexpired refresh token, none for another client's or an unknown one. */
async function readRefreshToken(
    token: string,
    party: OAuthClient,
    options: Pick<TokenReadOptions, "database" | "environment">,
): Promise<RefreshToken | undefined> {
    const found = await RefreshToken.find(token, options.database, options.environment);

    return found?.consent.clientId === party.clientId ? found.row : undefined;
}
