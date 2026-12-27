import {
    MAX_TOKEN_LIFETIME_MILLISECONDS,
    TOKEN_LIFETIME_MILLISECONDS,
    ACCESS_TOKEN_TYPE,
    AccessToken,
    TokenIdentity,
    TokenIssuerAuthority,
} from "@destack/access/token";
import { type Authentication, Caller, principal } from "@destack/access";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { Jwks, Jwt, type JwtClaims, type KeySet } from "@destack/identity";
import { CallError } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type Identifier, Uuid } from "@destack/schema";
import { Scope } from "@destack/sync";
import { USER_INFO_PATH } from "../authentication/path.ts";
import { OAuthError, SECOND_MILLISECONDS } from "../authentication/token.ts";
import type { UniverseOrigin } from "../address/address.ts";
import { Directory } from "../client/directory.ts";
import { AccountError } from "../error/error.ts";
import type { OAuthConsent } from "../object/oauth-consent.ts";
import { User } from "../object/user.ts";
import { RefreshToken } from "../object/refresh-token.ts";
import { space } from "../object/space.ts";
import { TokenResource } from "./resource.ts";
import { type Span, TelemetryScope } from "@destack/telemetry";
import { Failure } from "@destack/error";

/** How long an access token to a person's claims alone lives: ten minutes, as RFC 9068 practice. */
export const PERSON_TOKEN_MILLISECONDS = 10 * 60_000;

/** The JWT type of an ID token (RFC 7519 5.1). */
const ID_TOKEN_TYPE = "JWT";

/** The scope granting an ID token (OIDC Core 3.1.2.1). */
export const OPENID = "openid";

/** The scope granting a refresh token (OIDC Core 11). */
export const OFFLINE_ACCESS = "offline_access";

/** The media type of a posted form (RFC 6749 3.2). */
const FORM_TYPE = "application/x-www-form-urlencoded";

/** How long a grant may take before the token endpoint warns of it, in milliseconds. */
const SLOW_GRANT_MILLISECONDS = 2000;

/** A token request: its posted form and its headers, which may authenticate the client. */
export interface TokenRequest {
    /** The posted form's fields. */
    readonly body: Readonly<Record<string, string>>;
    /** The request's headers. */
    readonly headers: Headers;
}

/** A grant type the endpoint implements: its checks, then its issue or the step writing it. */
export type GrantType = (
    request: TokenRequest,
) => Promise<Issue | ((transaction: Transaction) => Promise<Issue>)>;

/** What a grant issues: an access token, and a consenting person's ID and refresh tokens. */
export interface Issue {
    /** The caller the access token describes. */
    readonly authentication: Authentication;
    /** The client receiving the tokens. */
    readonly clientId: string;
    /** The granted OAuth scopes. */
    readonly scopes: readonly string[];
    /** The package the access token is for, absent for a person's claims alone. */
    readonly resource?: string;
    /** The lifetime the caller asks for in milliseconds, a minute without one, ten at most. */
    readonly lifetime?: number;
    /** The consent of the person signing the client in, with the family its refresh tokens join. */
    readonly consent?: {
        /** The consent. */
        readonly row: OAuthConsent;
        /** The family the refresh token joins. */
        readonly family: string;
        /** The session the person signed in with. */
        readonly sessionId?: string;
        /** The client's value the ID token repeats. */
        readonly nonce?: string;
        /** The refresh token the grant spends, rotated in the same mutation as its successor. */
        readonly rotating?: RefreshToken;
    };
}

/** What the token endpoint signs, stores and times tokens with. */
export interface TokenEndpointOptions {
    /** The issuer's URL, which every token includes. */
    readonly issuer: string;
    /** The universe, below whose domains spaces answer. */
    readonly universe: UniverseOrigin;
    /** The account database with the people. */
    readonly database: DatabaseConnection;
    /** The account objects, which store the refresh tokens and read the universe's watermark. */
    readonly objects: Pick<ObjectStore, "mutate" | "as" | "watermark">;
    /** The clock, the randomness of token identifiers, the WebCrypto and the telemetry. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry">;
    /** Sign claims with the universe's active key. */
    readonly sign: (claims: JwtClaims, header: { readonly typ: string }) => Promise<string>;
    /** Read the universe's current key set, which access tokens verify with. */
    readonly keys: () => Promise<KeySet>;
}

/** The token endpoint: issue tokens to clients by their grants (RFC 6749 3.2). */
export class TokenEndpoint {
    /** The grants, by grant type. */
    readonly grants: ReadonlyMap<string, GrantType>;
    /** What the endpoint signs, stores and times tokens with. */
    readonly #options: TokenEndpointOptions;
    /** The endpoint's spans and durations. */
    readonly #scope: TelemetryScope;

    /** Issue tokens by grants. */
    constructor(options: TokenEndpointOptions, grants: ReadonlyMap<string, GrantType>) {
        this.#options = options;
        this.grants = grants;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Read a request's posted form, refusing another body (RFC 6749 3.2). */
    static async form(request: Request): Promise<Readonly<Record<string, string>>> {
        // refuse another body than a posted form
        const isForm = request.headers.get("content-type")?.startsWith(FORM_TYPE) === true;
        if (request.method !== "POST" || !isForm) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: the endpoint takes a posted form",
            );
        }

        // refuse a parameter given twice (RFC 6749 3.2)
        const form = new URLSearchParams(await request.text());
        const names = [...form.keys()];
        if (new Set(names).size !== names.length) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: a parameter is given more than once",
            );
        }

        return Object.fromEntries(form);
    }

    /** Take a posted token request, issuing its grant's tokens in one commit with its writes. */
    async fetch(request: Request): Promise<Response> {
        // find the request's grant, refusing an unsupported one
        const body = await TokenEndpoint.form(request);
        const type = body["grant_type"] ?? "";
        const grant = this.grants.get(type);
        if (grant === undefined) {
            throw OAuthError.of("GRANT_TYPE_INVALID", "grant_type is invalid: unsupported");
        }

        // trace the grant with its type, package and partition, warning if it stalls in flight
        const attributes = { "destack.oauth.grant_type": type };
        const traced = {
            ...attributes,
            ...(body["resource"] === undefined
                ? {}
                : { "destack.oauth.resource": body["resource"] }),
            ...(body["partition"] === undefined
                ? {}
                : { "destack.oauth.partition": body["partition"] }),
        };
        const { clock } = this.#options.environment;

        return this.#scope.span(
            "destack.oauth.grant",
            traced,
            async (span) => {
                // warn once while the grant is still running past the slow threshold
                const stop = new AbortController();
                void clock
                    .sleep(SLOW_GRANT_MILLISECONDS, stop.signal)
                    .then(() => {
                        this.#scope.log.warn("destack.oauth.slow", {
                            ...traced,
                            "destack.oauth.duration": SLOW_GRANT_MILLISECONDS,
                        });
                    })
                    .catch(() => {});
                try {
                    return await this.#grant(grant, { body, headers: request.headers }, span).catch(
                        (error: unknown) => this.#refuse(error),
                    );
                } finally {
                    stop.abort();
                }
            },
            { duration: { attributes } },
        );
    }

    /** Decide a grant, then issue its tokens in one transaction with its writes. */
    async #grant(grant: GrantType, request: TokenRequest, span: Span): Promise<Response> {
        // decide by the grant, refusing a grant check or an oversized token as an invalid grant
        const refuse = (error: unknown) => {
            throw TokenEndpoint.refusal(error);
        };
        const decided = await grant(request).catch(refuse);

        // issue a write-free grant's tokens as they are
        if (typeof decided !== "function") {
            TokenEndpoint.#trace(span, decided);

            return Response.json(await this.issue(decided).catch(refuse));
        }
        // write the grant's records and its tokens in one transaction otherwise
        else {
            const tokens = await this.#options.database
                .commit(async (transaction) => {
                    const issue = await decided(transaction).catch(refuse);
                    TokenEndpoint.#trace(span, issue);

                    return this.issue(issue, transaction).catch(refuse);
                })
                .catch(async (error: unknown) => this.#reused(error));

            return Response.json(tokens);
        }
    }

    /** Log a refused grant with its reason, then throw it. */
    #refuse(error: unknown): never {
        // log an OAuth refusal
        if (OAuthError.is(error)) {
            const { reason, message } = Failure.of(error);
            this.#scope.log.warn("destack.oauth.refused", {
                "destack.error.reason": reason,
                "error.message": message,
            });
        }
        throw error;
    }

    /** Record the subject a grant issues tokens to on its span. */
    static #trace(span: Span, issue: Issue): void {
        span.setAttribute("destack.oauth.subject", issue.authentication.caller.subject.id);
    }

    /** Issue a grant's tokens, ending the access token no later than its session or grant. */
    async issue(issue: Issue, transaction?: Transaction) {
        // time the access token as its caller asks up to the longest lifetime, refusing a lapsed session or grant
        const { issuer, environment } = this.#options;
        const now = environment.clock.now();
        const audience =
            issue.resource === undefined ? undefined : TokenResource.package(issue.resource);
        const lasts =
            audience === undefined
                ? PERSON_TOKEN_MILLISECONDS
                : Math.min(
                      issue.lifetime ?? TOKEN_LIFETIME_MILLISECONDS,
                      MAX_TOKEN_LIFETIME_MILLISECONDS,
                  );
        const lapse = issue.authentication.credential.expiresAt;
        if (lapse <= now) {
            throw OAuthError.of("GRANT_INVALID", "grant is invalid: the session or grant lapsed");
        }
        const ends = Math.min(now + lasts, lapse);

        // refuse a consenting person the universe suspended
        const { consent, scopes } = issue;
        if (
            consent !== undefined &&
            !(await User.maySignIn(this.#options.database, consent.row.scope))
        ) {
            throw OAuthError.of("GRANT_INVALID", "grant is invalid: sign-in revoked");
        }

        // address the package, and the person's claims with the openid scope
        const isOpenId = consent !== undefined && scopes.includes(OPENID);
        const audiences = [
            ...(issue.resource === undefined ? [] : [issue.resource]),
            ...(isOpenId ? [`${issuer}${USER_INFO_PATH}`] : []),
        ];
        if (audiences.length === 0) {
            throw OAuthError.of("TARGET_INVALID", "resource is invalid: missing");
        }

        // stamp the token with the universe's watermark, and limit one for reading
        const watermark = await this.#scope.span("destack.oauth.watermark", {}, () =>
            this.#options.objects.watermark(Scope.universe.id),
        );
        const { credential } = issue.authentication;
        const spaceId = await this.#space(issue);
        const isReadOnly = issue.resource !== undefined && TokenResource.isReadOnly(issue.resource);
        const authentication = {
            ...issue.authentication,
            credential: {
                ...credential,
                ...(spaceId === undefined ? {} : { scope: spaceId }),
                watermarks: [watermark],
                ...(isReadOnly ? { access: "read" as const } : {}),
            },
        };

        // sign the access token, and the person's ID and refresh tokens as the scopes grant
        const issuedAt = Math.floor(now / SECOND_MILLISECONDS);
        const expiresAt = Math.floor(ends / SECOND_MILLISECONDS);
        const accessToken = await this.#accessToken({
            ...issue,
            authentication,
            audiences,
            issuedAt,
            expiresAt,
        });
        const idToken = isOpenId
            ? await this.#idToken({ ...issue, consent, issuedAt, expiresAt })
            : undefined;
        const refreshToken = await this.#refresh(issue, transaction);

        return {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: expiresAt - issuedAt,
            scope: scopes.join(" "),
            refresh_token: refreshToken,
            id_token: idToken,
        };
    }

    /** Find the space whose endpoint a token is for, absent for a package or the universe. */
    async #space(issue: Issue): Promise<Identifier<"space"> | undefined> {
        // read the space's address
        const { database, universe } = this.#options;
        const { resource } = issue;
        const address =
            resource === undefined ? undefined : TokenResource.space(resource, universe);
        if (address === undefined) {
            return undefined;
        }

        // refuse a space that is gone
        const found = await new Directory(database.snapshot()).find(space, address);
        if (found === undefined) {
            throw OAuthError.of("GRANT_INVALID", `grant is invalid: space '${address}' is gone`);
        }

        return found.id;
    }

    /** Issue the refresh token the scopes grant, spending the one the grant rotates. */
    async #refresh(issue: Issue, transaction?: Transaction): Promise<string | undefined> {
        // issue a successor with the offline scope, and spend the rotated token alone without it, in the grant's transaction
        const { objects, environment } = this.#options;
        const { consent, scopes } = issue;
        if (consent === undefined) {
            return undefined;
        } else if (transaction === undefined) {
            throw new TypeError("a grant with a consent issues its tokens in a transaction");
        }
        const isOffline = scopes.includes(OFFLINE_ACCESS);
        const { assurance } = issue.authentication.credential;
        const terms = { ...consent, scopes, resource: issue.resource, assurance };
        try {
            return isOffline
                ? await RefreshToken.issue(objects, terms, environment, transaction)
                : await RefreshToken.spend(objects, consent.rotating, environment, transaction);
        } catch (error) {
            // mark a token spent before for its family's revocation once the transaction ends
            if (AccountError.is(error, "TOKEN_UNAUTHENTICATED") && consent.rotating !== undefined) {
                throw new ReusedToken(consent.rotating, error);
            }
            throw error;
        }
    }

    /** Revoke the family of a replayed refresh token, a sign of theft (RFC 9700 4.14.2). */
    async #reused(error: unknown): Promise<never> {
        // pass on any other failure
        if (!(error instanceof ReusedToken)) {
            throw error;
        }

        // revoke outside the rolled back transaction, then refuse
        const { objects, database, environment } = this.#options;
        await RefreshToken.revoke(objects, database, error.token, environment);
        throw OAuthError.of("GRANT_INVALID", "refresh token is invalid: was used before");
    }

    /** Read a grant check's refusal as an unauthorized client or an invalid grant. */
    static refusal(error: unknown): unknown {
        // pass on an OAuth error, and any failure that is no refusal
        const refused = CallError.refusal(error);
        if (OAuthError.is(error) || refused === undefined) {
            return error;
        }

        // answer denials as unauthorized_client (RFC 6749 5.2)
        const reason = refused.code === "FORBIDDEN" ? "CLIENT_INVALID" : "GRANT_INVALID";

        return OAuthError.of(reason, refused.message, { cause: error });
    }

    /** Sign an access token for a caller toward its audiences. */
    async #accessToken(
        terms: Pick<Issue, "authentication" | "clientId" | "scopes" | "consent"> & {
            /** The receivers: the package's resource and the userinfo endpoint. */
            readonly audiences: readonly string[];
            /** The issue time, in UTC epoch seconds. */
            readonly issuedAt: number;
            /** The expiry, in UTC epoch seconds. */
            readonly expiresAt: number;
        },
    ): Promise<string> {
        // write the Destack claims within the universe's authority
        const options = this.#options;
        const { authentication } = terms;
        TokenIssuerAuthority.require({ kind: "universe" }, authentication);
        const [single] = terms.audiences;
        const signed = await options.sign(
            {
                ...TokenIdentity.claims(authentication),
                iss: options.issuer,
                sub: authentication.caller.subject.id,
                aud:
                    terms.audiences.length === 1 && single !== undefined
                        ? single
                        : [...terms.audiences],
                client_id: terms.clientId,
                sid: terms.consent?.sessionId,
                scope: terms.scopes.join(" "),
                jti: Uuid.v4(options.environment.random).replaceAll("-", ""),
                iat: terms.issuedAt,
                exp: terms.expiresAt,
            },
            { typ: ACCESS_TOKEN_TYPE },
        );

        return AccessToken.require(signed);
    }

    /** Sign an ID token of a consenting person for the client (OIDC Core 2). */
    #idToken(
        terms: Pick<Issue, "authentication" | "clientId"> & {
            /** The person's consent, the session they signed in with and the client's nonce. */
            readonly consent: NonNullable<Issue["consent"]>;
            /** The issue time, in UTC epoch seconds. */
            readonly issuedAt: number;
            /** The expiry, in UTC epoch seconds. */
            readonly expiresAt: number;
        },
    ): Promise<string> {
        // state when the person authenticated, as their session's assurance says
        const options = this.#options;
        const { consent } = terms;
        const authenticatedAt = terms.authentication.credential.assurance?.authenticatedAt;

        return options.sign(
            {
                iss: options.issuer,
                sub: consent.row.scope,
                aud: terms.clientId,
                azp: terms.clientId,
                iat: terms.issuedAt,
                exp: terms.expiresAt,
                auth_time:
                    authenticatedAt === undefined
                        ? undefined
                        : Math.floor(authenticatedAt / SECOND_MILLISECONDS),
                sid: consent.sessionId,
                nonce: consent.nonce,
            },
            { typ: ID_TOKEN_TYPE },
        );
    }

    /** Verify an access token the endpoint signed, for an audience when given. */
    async verify(token: string, audience: string | undefined): Promise<JwtClaims> {
        // verify the token by the universe's current keys, refusing any failure as an invalid token
        const options = this.#options;
        const { crypto } = options.environment;
        const keys = Jwks.local(await options.keys(), crypto);
        const verified = await Jwt.verify(
            token,
            keys,
            {
                typ: ACCESS_TOKEN_TYPE,
                issuer: options.issuer,
                ...(audience === undefined ? {} : { audience }),
                algorithms: ["ES256"],
                now: options.environment.clock.now(),
            },
            crypto,
        ).catch((error: unknown) => {
            throw OAuthError.of(
                "TOKEN_UNAUTHENTICATED",
                "authentication required: the access token is invalid",
                { cause: error },
            );
        });

        return verified.claims;
    }

    /** Read the client a caller's token goes to: its client, else its sending key holder. */
    static client(authentication: Authentication): string {
        // refuse a person's token without a client, as a person holds no keys
        const { caller, credential } = authentication;
        const sender = Caller.sender(caller);
        if (credential.client === undefined && principal.user.is(sender)) {
            throw OAuthError.of("GRANT_INVALID", "grant is invalid: a user's token needs a client");
        }

        return credential.client ?? sender.id;
    }
}

/** Split a space-separated parameter into its values, such as scopes (RFC 6749 3.3). */
export function spaceSeparated(value: string | undefined): string[] {
    return (value ?? "").split(" ").filter((word) => word !== "");
}

/** The replay of a refresh token spent before, whose family the endpoint revokes. */
class ReusedToken extends Error {
    /** The replayed token. */
    readonly token: RefreshToken;

    /** Mark a replayed token. */
    constructor(token: RefreshToken, cause: unknown) {
        super(`refresh token ${token.id} was used before`, { cause });
        this.token = token;
    }
}
