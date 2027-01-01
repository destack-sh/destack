import type { SpaceAddress, UniverseOrigin } from "../address/address.ts";
import type { AuthContext } from "better-auth";
import { type AssertionVerifier, Pkce } from "@destack/access/token";
import { Denial, Grant, type GrantPermission, principal } from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import { Directory } from "../client/directory.ts";
import { HOME_INSTALLATION } from "../object/account.ts";
import { space } from "../object/space.ts";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import type { ObjectStore } from "@destack/object/server";
import { PackageId } from "@destack/package";
import { present, schema } from "@destack/schema";
import { RequestId, Scope, Subject } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { OAUTH_ERROR_CODES, OAuthError, SECOND_MILLISECONDS } from "../authentication/token.ts";
import {
    AuthorizationRequestDecision,
    AuthorizationRequestOutcome,
    AuthorizationRequestReview,
    type ConsentDecision,
    ConsentRequest,
    type Requester,
} from "../authentication/request.ts";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { Session, type UserSession } from "../object/session.ts";
import { SpaceSession } from "../object/space-session.ts";
import { user } from "../object/user.ts";
import { AccountError } from "../error/error.ts";
import { AuthorizationCode, authorizationCode } from "../object/authorization-code.ts";
import {
    type AuthorizationRequest,
    authorizationRequest,
    Prompt,
} from "../object/authorization-request.ts";
import { Client, client } from "../object/client.ts";
import { machine } from "../object/machine.ts";
import { OAuthConsent, oauthConsent } from "../object/oauth-consent.ts";
import { ClientAuthentication, OAuthClient } from "./party.ts";
import { TokenResource } from "./resource.ts";
import { spaceSeparated, TokenEndpoint, type GrantType } from "./token.ts";
import { Credential } from "../credential/credential.ts";

/** The prefix of a stored request's reference (RFC 9126 2.2). */
const REQUEST_URI = "urn:ietf:params:oauth:request_uri:";

/** How long a stored request waits for the person: ten minutes to sign in and consent. */
const REQUEST_MILLISECONDS = 10 * 60_000;

/** How long a code waits for its redemption: a minute, as the client redeems it at once. */
const CODE_MILLISECONDS = 60_000;

/** The assurance level of each acr value a request may ask, NIST SP 800-63's AALs. */
const ACR_LEVELS: ReadonlyMap<string, number> = new Map([
    ["aal1", 1],
    ["aal2", 2],
    ["aal3", 3],
]);

/** The longest max_age a request may ask: a year in seconds, longer than any session lasts. */
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** The status a browser follows to the next page of an authorization (RFC 9110 15.4.3). */
const FOUND = 302;

/** The status of a pushed request's reference (RFC 9126 2.2). */
const CREATED = 201;

/** An authorization request's parameters beside the client and redirect (RFC 6749 4.1.1). */
const AuthorizationQuery = schema.looseObject({
    /** The flow, the authorization code's alone. */
    response_type: schema.string(),
    /** The asked scopes, space separated. */
    scope: schema.string().exactOptional(),
    /** The client's opaque value. */
    state: schema.string().min(1).exactOptional(),
    /** The client's value the ID token repeats. */
    nonce: schema.string().min(1).exactOptional(),
    /** The S256 challenge of the client's verifier. */
    code_challenge: schema.string().min(43).max(128),
    /** The challenge's method, S256 alone. */
    code_challenge_method: schema.string(),
    /** The package the tokens are for, as its resource. */
    resource: schema.string().min(1).exactOptional(),
    /** The prompts, space separated. */
    prompt: schema.string().exactOptional(),
    /** The package whose call the sign-in confirms, absent for a sign-in alone. */
    package_id: PackageId.exactOptional(),
    /** The assurance levels the sign-in meets, NIST's aal1 to aal3 (OIDC Core 3.1.2.1). */
    acr_values: schema.string().exactOptional(),
    /** The longest age of the person's sign-in, in seconds, at most a year. */
    max_age: schema
        .string()
        .regex(/^\d+$/u)
        .transform((seconds) => Number(seconds))
        .pipe(schema.number().int().max(MAX_AGE_SECONDS))
        .exactOptional(),
});

/** A request object's authorization details: the one grant an installation asks. */
const AuthorizationDetails = schema.array(ConsentRequest).length(1);

/** A code redemption: the code, its redirect and the verifier (RFC 6749 4.1.3, RFC 7636 4.5). */
const CodeRequest = schema.looseObject({
    /** The code. */
    code: schema.string().min(1),
    /** The redirect the code returned to. */
    redirect_uri: schema.string().min(1),
    /** The verifier the code's challenge commits to. */
    code_verifier: schema.string().min(43).max(128),
    /** The package asked for, the authorized one. */
    resource: schema.string().min(1).exactOptional(),
});

/** What the authorization endpoint reads and stores requests, consents and codes with. */
export interface AuthorizationOptions {
    /** The issuer's URL, which every answer to a client includes (RFC 9207). */
    readonly issuer: string;
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The account database. */
    readonly database: DatabaseConnection;
    /** The account objects, which store requests, consents, codes and devices' clients. */
    readonly objects: Pick<ObjectStore, "mutate" | "as" | "database" | "environment" | "typeOf">;
    /** The clock, the randomness of codes, WebCrypto and optional network for CIMD. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry"> & {
        readonly network?: Pick<Environment["network"], "fetch">;
    };
    /** The sign-in page, which continues a request once the person signs in. */
    readonly signIn: URL;
    /** Where a signed-in person confirms it is them. */
    readonly confirm: URL;
    /** The consent page, which decides a request. */
    readonly consent: URL;
    /** Read the session a browser's request signs in, none for a signed-out browser. */
    readonly session: (headers: Headers) => Promise<string | undefined>;
    /** The policies deciding which space a page shows its person. */
    readonly authorizer: Pick<Authorizer, "permits">;
    /** Verify the request objects spaces and machines sign (RFC 9101). */
    readonly requests: Pick<AssertionVerifier, "verify">;
}

/** A stored request a page shows: its client, and whether its person must sign in again. */
export interface AuthorizationReview {
    /** The stored request. */
    readonly request: AuthorizationRequest;
    /** The client asking. */
    readonly party: OAuthClient;
    /** The person's live session, absent while signed out. */
    readonly session: Session | undefined;
    /** Whether the person must sign in again before the request continues. */
    readonly isLoginDue: boolean;
    /** What the person must consent to, null without a grant asked. */
    readonly due: ConsentRequest | null;
    /** The title of the space asking or acted in, null for one the person may not read. */
    readonly space: string | null;
    /** What sends the person. */
    readonly requester: Requester;
}

/** What a signed request states beside its parameters. */
interface RequestStatement {
    /** The grant an installation asks for. */
    readonly grant?: ConsentRequest | undefined;
    /** The refused call a computer's person confirms. */
    readonly denial?: Denial | undefined;
    /** The computer that signed the request object. */
    readonly machine?: Subject | undefined;
}

/** The authorization endpoint: send a person to sign in and consent, then back (RFC 6749 3.1). */
export class AuthorizationEndpoint {
    /** What the endpoint reads and stores with. */
    readonly #options: AuthorizationOptions;
    /** The telemetry its refusals log to. */
    readonly #scope: TelemetryScope;

    /** Answer authorization requests. */
    constructor(options: AuthorizationOptions) {
        this.#options = options;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Answer an authorization request: a sign-in, a consent, or the code at the client. */
    async fetch(request: Request): Promise<Response> {
        // find the client and the request, answering a refusal before the redirect as a page
        const query = new URL(request.url).searchParams;
        const asked = await this.#read(query).catch((error: unknown) => this.#refusal(error));
        if (asked instanceof Response) {
            return asked;
        }

        // continue the request, returning a refusal of it to the client
        const { party, stored } = asked;

        return this.#continue(party, stored, request.headers).catch((error: unknown) =>
            this.#refuse(stored, error),
        );
    }

    /** Read a stored request a page continues, with its client and its person's session. */
    async review(requestUri: string, headers: Headers): Promise<AuthorizationReview> {
        // read the request, its client and the person's session
        const request = await this.#stored(requestUri);
        const party = await OAuthClient.find(
            request.clientId,
            this.#options.database,
            this.#options.universe,
            this.#options.environment.network,
        );
        const live = await this.#session(headers);
        const session = live?.session;
        const standing =
            session === undefined || request.grant === null
                ? undefined
                : await this.#standing(session, request.grant.delegate);

        // find the space asking or acted in, which only a signed-in person reads
        const { registration } = party;
        const asking =
            session === undefined
                ? null
                : registration.kind === "installation"
                  ? await this.#titled(registration.space)
                  : await this.#acted(request, session);

        return {
            request,
            party,
            session,
            space: asking,
            requester: await this.#requester(request, party, session),
            isLoginDue: live === undefined || this.#isLoginDue(request, live),
            due:
                request.grant === null
                    ? null
                    : await this.#due(request.grant, session, standing?.permissions ?? []),
        };
    }

    /** Read the title of the space at an address, null for none. */
    async #titled(address: SpaceAddress): Promise<string | null> {
        // find the space, then read its row
        const snapshot = this.#options.database.snapshot();
        const reference = await new Directory(snapshot).find(space, address);
        const row =
            reference === undefined
                ? undefined
                : await snapshot.read(space.table).findFirst({ where: { id: reference.id } });

        return row?.title ?? null;
    }

    /** Read the title of the space a refused call acts in, null for one the person may not read. */
    async #acted(request: AuthorizationRequest, session: Session): Promise<string | null> {
        // read the space the call acts on, else the one it acts in
        const { denial } = request;
        if (denial === null) {
            return null;
        }
        const { permission, scope, objectId } = denial;
        const { packageId, type } = space.typeReference;
        const isSpace = permission.packageId === packageId && permission.type === type;
        const id = schema.identifier("space").safeParse(isSpace ? objectId : scope);
        const snapshot = this.#options.database.snapshot();
        const row = id.success
            ? await snapshot.read(space.table).findFirst({ where: { id: id.data } })
            : undefined;
        if (row === undefined) {
            return null;
        }

        // show the title to a person who may read the space
        const isReadable = await this.#options.authorizer.permits(
            snapshot,
            principal.user.reference(Scope.universe.id, session.user.id),
            space.permission("read"),
            space.reference(row.scope, row.id),
            this.#options.environment.clock.now(),
        );

        return isReadable ? row.title : null;
    }

    /** Read what sends the person: a page, a computer they signed in on, or an unknown program. */
    async #requester(
        request: AuthorizationRequest,
        party: OAuthClient,
        session: Session | undefined,
    ): Promise<Requester> {
        // leave a page, whose client the review names
        if (party.registration.kind !== "device") {
            return { kind: "page" };
        } else if (request.machine === null || session === undefined) {
            return { kind: "unknown" };
        }

        // find a client of the person on the computer
        const snapshot = this.#options.database.snapshot();
        const id = machine.identifier(request.machine.id);
        const known = await snapshot.read(client.table).findFirst({
            where: { scope: session.user.id, machine: { id }, revokedAt: { isNull: true } },
        });
        const row =
            known === undefined
                ? undefined
                : await snapshot.read(machine.table).findFirst({ where: { id } });

        return row === undefined
            ? { kind: "unknown" }
            : { kind: "computer", name: row.name, platform: row.platform };
    }

    /** Read what a grant asked needs a person's consent for, beyond what they granted. */
    async #due(
        asked: ConsentRequest,
        session: Session | undefined,
        granted: readonly GrantPermission[],
    ): Promise<ConsentRequest> {
        // ask a signed-out person for everything
        const remaining = ConsentRequest.remaining(asked, granted);
        if (session === undefined) {
            return remaining;
        }

        // ask the person for the rest
        const { database, objects } = this.#options;

        return ConsentRequest.due(remaining, session.user.id, {
            snapshot: database.snapshot(),
            find: (type) => objects.typeOf({ type }),
        });
    }

    /** Decide a stored request as its person, answering the redirect with a code or a denial. */
    async decide(requestUri: string, headers: Headers, decision: ConsentDecision): Promise<string> {
        // return a signed-in person's denial to the client
        const { request, party, session, isLoginDue } = await this.review(requestUri, headers);
        if (session !== undefined && decision === "deny") {
            await this.#spend(request);

            return this.#location(request, {
                error: "access_denied",
                error_description: "the person denied access",
            });
        }
        // refuse an approval without a session that meets the request
        else if (session === undefined || isLoginDue) {
            throw AccountError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the person is not signed in",
            );
        }

        // refuse a grant that the delegate may not have
        if (request.grant !== null) {
            await this.#due(request.grant, session, []);
        }

        // refuse approving for this sign-in alone a request with no grant, or one merging into a standing grant
        const standing =
            request.grant === null
                ? undefined
                : await this.#standing(session, request.grant.delegate);
        if (decision === "approve-once" && (request.grant === null || standing !== undefined)) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: only a first grant can last for this sign-in",
            );
        }

        // register a device's client for the person, grant the client the scopes and return the code, in one commit
        const { objects, environment, database } = this.#options;
        const now = environment.clock.now();
        const code = await Credential.create("authorization-code", environment);

        return database.commit(async (transaction) => {
            // register a device's client, record the consent, grant what was asked, then issue the code
            await this.#register(party, request, session.user.id, transaction);
            const consent = await OAuthConsent.grant(
                objects,
                {
                    clientId: party.clientId,
                    name: party.name,
                    userId: session.user.id,
                    scopes: request.scopes,
                },
                now,
                transaction,
            );
            if (request.grant !== null) {
                await ConsentRequest.merge(request.grant, session.user.id, {
                    objects: this.#options.objects,
                    environment: this.#options.environment,
                    transaction,
                    ...(decision === "approve-once" ? { session } : {}),
                });
            }

            return this.#issue(party, request, consent, session, code, transaction);
        });
    }

    /** Register a device's client for its person, by the redirect it asks with. */
    async #register(
        party: OAuthClient,
        request: AuthorizationRequest,
        userId: string,
        transaction: Transaction,
    ): Promise<void> {
        // leave every other client, which registers on its own
        const { objects, environment, universe } = this.#options;
        if (party.registration.kind === "device") {
            const kind = request.redirectUri === universe.mobileRedirect ? "mobile" : "native";
            const device = { id: party.clientId, kind } as const;
            await Client.register(objects, device, userId, environment.clock.now(), transaction);
        }
    }

    /** Read the person's standing grant to a delegate: unexpired, and lasting or this sign-in's. */
    async #standing(session: Session, delegate: Subject): Promise<Grant | undefined> {
        // find the person's unexpired grant to the delegate
        const standing = await Grant.find(
            this.#options.database.snapshot(),
            { delegator: principal.user.reference(Scope.universe.id, session.user.id), delegate },
            this.#options.environment.clock.now(),
        );

        // leave out a grant for another sign-in alone, which ended with it
        return standing?.sessionId === null || standing?.sessionId === session.id
            ? standing
            : undefined;
    }

    /** Store a request its client pushes, answering its reference (RFC 9126 2). */
    async push(request: Request): Promise<Response> {
        // read the client's form, refusing a reference in place of a request (RFC 9126 2.1)
        const form = new URLSearchParams(await TokenEndpoint.form(request));
        if (form.has("request_uri")) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: a pushed request includes request_uri",
            );
        }
        const party = await this.#client(form);

        // read an installation origin's request from the object its space signs (RFC 9101)
        const signed = form.get("request");
        if (party.registration.kind === "installation" && signed === null) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: an installation's origin signs its requests",
            );
        }
        const { parameters, ...stated } =
            signed === null ? { parameters: form } : await this.#unsign(signed, party);

        // store the request, then answer its reference and its lifetime
        const redirectUri = AuthorizationEndpoint.#redirect(parameters, party);
        const stored = await this.#push(parameters, party, redirectUri, stated);
        const lifetime = stored.expiresAt - this.#options.environment.clock.now();
        const pushed = {
            request_uri: `${REQUEST_URI}${stored.id}`,
            expires_in: Math.floor(lifetime / SECOND_MILLISECONDS),
        };

        return Response.json(pushed, { status: CREATED });
    }

    /** Read a request's enabled client, and its stored or newly stored request. */
    async #read(
        query: URLSearchParams,
    ): Promise<{ readonly party: OAuthClient; readonly stored: AuthorizationRequest } | Response> {
        // find the enabled client
        const party = await this.#client(query);

        // continue a stored request of the client
        const requestUri = query.get("request_uri");
        if (requestUri !== null) {
            const stored = await this.#stored(requestUri);
            if (stored.clientId !== party.clientId) {
                throw OAuthError.of(
                    "REQUEST_URI_INVALID",
                    "request_uri is invalid: the request is another client's",
                );
            }

            return { party, stored };
        }
        // refuse a request object here, which its client pushes instead (RFC 9126)
        else if (party.registration.kind === "installation" || query.has("request")) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: push a signed request to the pushed authorization endpoint",
            );
        }

        // check a new request's redirect, then store the request, returning its refusal to the redirect
        const redirectUri = AuthorizationEndpoint.#redirect(query, party);
        const stored = await this.#push(query, party, redirectUri, {}).catch((error: unknown) =>
            this.#refuse({ redirectUri, state: query.get("state") }, error),
        );

        return stored instanceof Response ? stored : { party, stored };
    }

    /** Find the enabled client a request names. */
    async #client(parameters: URLSearchParams): Promise<OAuthClient> {
        // find the client, refusing a disabled one
        const clientId = parameters.get("client_id");
        if (clientId === null) {
            throw OAuthError.of("REQUEST_INVALID", "request is invalid: missing client");
        }
        const party = await OAuthClient.find(
            clientId,
            this.#options.database,
            this.#options.universe,
            this.#options.environment.network,
        );
        party.requireEnabled();

        return party;
    }

    /** Read a request's redirect, refusing one its client did not register. */
    static #redirect(parameters: URLSearchParams, party: OAuthClient): string {
        // require a redirect the client registered
        const redirectUri = parameters.get("redirect_uri");
        if (redirectUri === null) {
            throw OAuthError.of("REQUEST_INVALID", "request is invalid: missing redirect_uri");
        }
        party.requireRedirect(redirectUri);

        return redirectUri;
    }

    /** Read a request object its client's space or computer signed (RFC 9101). */
    async #unsign(
        signed: string,
        party: OAuthClient,
    ): Promise<RequestStatement & { readonly parameters: URLSearchParams }> {
        // verify the request object as signed for this issuer
        const { registration } = party;
        const { environment, database, requests } = this.#options;
        const { authentication, claims } = await requests
            .verify(signed, environment.clock.now())
            .catch((error: unknown) => {
                throw OAuthError.of(
                    "REQUEST_OBJECT_INVALID",
                    "request object is invalid: does not verify",
                    {
                        cause: error,
                    },
                );
            });

        // read the parameters of the request object
        const parameters = new URLSearchParams(
            Object.entries(claims).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
        );

        // read the refused call from the computer of a device's client
        const signer = authentication.caller.subject;
        const isOwn = claims["client_id"] === party.clientId;
        if (registration.kind === "device" && principal.machine.is(signer) && isOwn) {
            const stated = claims["denial"];
            const denial = Denial.safeParse(stated).data;
            if (stated !== undefined && denial === undefined) {
                throw OAuthError.of(
                    "REQUEST_OBJECT_INVALID",
                    "request object is invalid: its denial is invalid",
                );
            }

            return { parameters, machine: signer, denial };
        }

        // require the space of the client's own origin to sign it, for that client
        const signerSpace = principal.space.is(signer) ? signer.id : signer.scope;
        const named =
            registration.kind === "installation"
                ? await new Directory(database.snapshot()).find(space, registration.space)
                : undefined;
        if (named?.id !== signerSpace || !isOwn) {
            throw OAuthError.of(
                "REQUEST_OBJECT_INVALID",
                "request object is invalid: another client's",
            );
        }

        // read the one grant it asks for the signing installation
        const details = claims["authorization_details"];
        const asked = details === undefined ? undefined : AuthorizationDetails.safeParse(details);
        if (asked !== undefined && !asked.success) {
            throw OAuthError.of(
                "REQUEST_OBJECT_INVALID",
                "request object is invalid: its authorization_details are invalid",
            );
        }
        const [detail] = asked?.data ?? [];
        if (detail !== undefined && !Subject.same(detail.delegate, signer)) {
            throw OAuthError.of(
                "REQUEST_OBJECT_INVALID",
                "request object is invalid: a space signs grants for its own installation",
            );
        }
        // refuse another space's grant, and another installation's unless Home asks
        else if (
            detail !== undefined &&
            registration.kind === "installation" &&
            (detail.space !== registration.space ||
                (registration.installation !== null &&
                    registration.installation !== HOME_INSTALLATION &&
                    detail.installation !== registration.installation))
        ) {
            throw OAuthError.of(
                "REQUEST_OBJECT_INVALID",
                "request object is invalid: the grant names another installation than the origin asking",
            );
        }

        return { parameters, grant: detail };
    }

    /** Continue a stored request: send the person to sign in or consent, else return the code. */
    async #continue(
        party: OAuthClient,
        stored: AuthorizationRequest,
        headers: Headers,
    ): Promise<Response> {
        // read the person's session and their consent to the client
        const live = await this.#session(headers);
        const session = live?.session;
        const consent =
            session === undefined
                ? undefined
                : await this.#options.database
                      .snapshot()
                      .read(oauthConsent.table)
                      .findFirst({ where: { clientId: party.clientId, scope: session.user.id } });

        // decide what the request still needs
        const isLoginDue = live === undefined || this.#isLoginDue(stored, live);

        // read what the standing grant lacks
        const standing =
            stored.grant === null || session === undefined
                ? undefined
                : await this.#standing(session, stored.grant.delegate);
        const remaining =
            stored.grant === null
                ? null
                : ConsentRequest.remaining(stored.grant, standing?.permissions ?? []);

        // decide whether to ask consent, which signing in to the phone app gives
        const due =
            session === undefined || remaining === null
                ? undefined
                : await this.#due(remaining, session, []);
        const isConsentDue =
            party.registration.kind === "installation"
                ? due !== undefined && due.permissions.length > 0
                : stored.redirectUri !== this.#options.universe.mobileRedirect &&
                  (consent === undefined ||
                      stored.prompts.includes("consent") ||
                      stored.scopes.some((scope) => !consent.scopes.includes(scope)));

        // refuse a level the person's enrolled methods never reach, which signing in again cannot meet
        const isUnreachable =
            session !== undefined &&
            stored.assurance !== null &&
            (await Session.reachable(session, this.#options.database)) < stored.assurance;
        if (isUnreachable) {
            throw OAuthError.of(
                "AUTHENTICATION_INVALID",
                "authentication is invalid: add a passkey to sign in this strongly",
            );
        }
        // refuse to interact when the client asked for no prompt (OIDC Core 3.1.2.6)
        else if (stored.prompts.includes("none") && isLoginDue) {
            throw OAuthError.of("LOGIN_REQUIRED", AuthorizationEndpoint.#cause(headers, session));
        }
        // refuse to ask for consent when the client asked for no prompt
        else if (stored.prompts.includes("none") && isConsentDue) {
            throw OAuthError.of(
                "CONSENT_REQUIRED",
                "consent is required: the person must consent",
                {
                    data: { authorization_details: [] },
                },
            );
        }
        // send the person to sign in, then back to the request
        else if (session === undefined || (isLoginDue && stored.assurance === null)) {
            return found(this.#page(this.#options.signIn, stored));
        }
        // send a signed-in person to confirm it is them at the level asked for
        else if (isLoginDue) {
            return found(this.#page(this.#options.confirm, stored));
        }
        // send the person to consent to the request
        else if (isConsentDue) {
            return found(this.#page(this.#options.consent, stored));
        }
        // merge the rest and return the code in one commit
        else {
            const { database, environment, objects } = this.#options;
            const code = await Credential.create("authorization-code", environment);
            const location = await database.commit(async (transaction) => {
                // register a device's client, then record the consent where it is new
                await this.#register(party, stored, session.user.id, transaction);
                const accepted =
                    party.registration.kind === "installation" || consent === undefined
                        ? await OAuthConsent.grant(
                              objects,
                              {
                                  clientId: party.clientId,
                                  name: party.name,
                                  userId: session.user.id,
                                  scopes: stored.scopes,
                              },
                              environment.clock.now(),
                              transaction,
                          )
                        : consent;

                // merge the rest into the person's grant
                if (remaining !== null && remaining.permissions.length > 0) {
                    const isOnce = standing !== undefined && standing.sessionId !== null;
                    await ConsentRequest.merge(remaining, session.user.id, {
                        objects: this.#options.objects,
                        environment: this.#options.environment,
                        transaction,
                        ...(isOnce ? { session } : {}),
                    });
                }

                return this.#issue(party, stored, accepted, session, code, transaction);
            });

            return found(location);
        }
    }

    /** Store a new request from its parameters, refusing a request the client may not make. */
    async #push(
        query: URLSearchParams,
        party: OAuthClient,
        redirectUri: string,
        stated: RequestStatement,
    ): Promise<AuthorizationRequest> {
        // refuse another flow than the code's with S256 (RFC 7636 4.4.1)
        const parsed = AuthorizationQuery.safeParse(Object.fromEntries(query));
        if (!parsed.success) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "authorization request is invalid: does not match its schema",
            );
        }
        const asked = parsed.data;
        if (asked.response_type !== "code") {
            throw OAuthError.of("RESPONSE_TYPE_INVALID", "response_type is invalid: must be code");
        }
        // refuse another challenge method than S256
        else if (asked.code_challenge_method !== "S256") {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "code_challenge_method is invalid: must be S256",
            );
        }

        // refuse prompts beside none, and scopes and resources the client may not ask for
        const prompts = Prompt.array().safeParse(spaceSeparated(asked.prompt));
        const scopes = spaceSeparated(asked.scope);
        party.requireScopes(scopes);
        party.requireResource(asked.resource);
        if (!prompts.success || (prompts.data.includes("none") && prompts.data.length > 1)) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "prompt is invalid: must be known values, with 'none' alone",
            );
        }

        // refuse a phone's request without a fresh sign-in, as the session ends with the code
        const isMobile = redirectUri === this.#options.universe.mobileRedirect;
        if (isMobile && !prompts.data.includes("login")) {
            throw OAuthError.of("REQUEST_INVALID", "prompt is invalid: a phone must ask for login");
        }

        // read the lowest assurance level the acr values accept, refusing an unknown value
        const levels = spaceSeparated(asked.acr_values).map((value) => ACR_LEVELS.get(value));
        if (levels.some((level) => level === undefined)) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "acr_values is invalid: must be aal1, aal2 or aal3",
            );
        }
        const assurance =
            levels.length === 0 ? null : Math.min(...levels.flatMap((level) => level ?? []));

        // store the request until the person had time to sign in and consent
        const { objects, environment } = this.#options;
        const [created] = await objects.mutate(objects.as(authorizationRequest), {
            id: RequestId.create(environment),
            calls: [
                authorizationRequest.call("create", {
                    ...authorizationRequest.in(Scope.universe.id),
                    clientId: party.clientId,
                    redirectUri,
                    scopes,
                    state: asked.state ?? null,
                    nonce: asked.nonce ?? null,
                    codeChallenge: asked.code_challenge,
                    resource: asked.resource ?? null,
                    prompts: prompts.data,
                    maxAge:
                        asked.max_age === undefined ? null : asked.max_age * SECOND_MILLISECONDS,
                    assurance,
                    packageId:
                        party.registration.kind === "installation"
                            ? (asked.package_id ?? null)
                            : (stated.denial?.permission.packageId ?? null),
                    denial: stated.denial ?? null,
                    machine: stated.machine ?? null,
                    grant: stated.grant ?? null,
                    expiresAt: environment.clock.now() + REQUEST_MILLISECONDS,
                }),
            ],
        });

        return this.#stored(`${REQUEST_URI}${created.id}`);
    }

    /** Send a request refused before its redirect exists to the sign-in page (RFC 6749 4.1.2.1). */
    #refusal(error: unknown): Response {
        // pass on a failure that is no OAuth refusal
        if (!OAuthError.is(error)) {
            throw error;
        }

        // show the refusal on the sign-in page, as Ory Hydra's error URL does
        const { message } = this.#log(error);
        const url = new URL(this.#options.signIn);
        url.searchParams.set("error", OAUTH_ERROR_CODES[error.reason]);
        url.searchParams.set("error_description", message);

        return found(url.href);
    }

    /** Address a page continuing a stored request by its reference. */
    #page(page: URL, stored: AuthorizationRequest): string {
        // name the client and the stored request
        const url = new URL(page);
        url.searchParams.set("client_id", stored.clientId);
        url.searchParams.set("request_uri", `${REQUEST_URI}${stored.id}`);

        return url.href;
    }

    /** Read a stored request by its reference, refusing an unknown or lapsed one. */
    async #stored(requestUri: string): Promise<AuthorizationRequest> {
        // read the request the reference names
        const id = schema
            .identifier("authorization-request")
            .safeParse(requestUri.slice(REQUEST_URI.length));
        const row =
            requestUri.startsWith(REQUEST_URI) && id.success
                ? await this.#options.database
                      .snapshot()
                      .read(authorizationRequest.table)
                      .findFirst({ where: { id: id.data } })
                : undefined;
        const now = this.#options.environment.clock.now();
        if (row === undefined || authorizationRequest.lifecycle.phase(row, now) === "expired") {
            throw OAuthError.of(
                "REQUEST_URI_INVALID",
                "request_uri is invalid: the authorization request lapsed",
            );
        }

        return row;
    }

    /** Remove a decided request. */
    async #spend(stored: AuthorizationRequest, transaction?: Transaction): Promise<void> {
        const { objects, environment } = this.#options;
        await objects.mutate(
            objects.as(authorizationRequest),
            {
                id: RequestId.create(environment),
                calls: [authorizationRequest.call("delete", authorizationRequest.target(stored))],
            },
            transaction === undefined ? {} : { transaction },
        );
    }

    /** Read the live session a browser's request signs in. */
    async #session(headers: Headers): Promise<UserSession | undefined> {
        // read the browser's session, none while signed out
        const id = await this.#options.session(headers);
        if (id === undefined) {
            return undefined;
        }
        const { database, environment } = this.#options;

        return await Session.read(id, database, environment.clock.now());
    }

    /** Log a refusal with its reason. */
    #log(error: unknown): Failure {
        const failure = Failure.of(error);
        this.#scope.log.warn("destack.oauth.refused", {
            "destack.error.reason": failure.reason,
            "error.message": failure.message,
        });

        return failure;
    }

    /** Describe why a request without a prompt needs a sign-in, as its refusal's message. */
    static #cause(headers: Headers, session: Session | undefined): string {
        // tell a missing credential from one that reads no session
        const hasCredential = headers.has("cookie") || headers.has("authorization");
        if (session !== undefined) {
            return "login is required: the person's sign-in is too old or too weak";
        } else if (hasCredential) {
            return "login is required: the credential reads no live session";
        } else {
            return "login is required: the request presents no credential";
        }
    }

    /** Report whether a person signed in before the request must sign in again. */
    #isLoginDue(stored: AuthorizationRequest, { session, assurance }: UserSession): boolean {
        const { authenticatedAt } = session;
        const now = this.#options.environment.clock.now();
        // require a sign-in of a session that never completed one
        if (authenticatedAt === null) {
            return true;
        }
        // require a sign-in below the level the request asks
        else if (stored.assurance !== null && (assurance?.level ?? 0) < stored.assurance) {
            return true;
        }
        // accept any sign-in after the request arrived, however short its longest age
        else if (authenticatedAt >= stored.createdAt) {
            return false;
        }
        // require a new sign-in for a login prompt, or past the longest age
        else {
            const isTooOld = stored.maxAge !== null && authenticatedAt < now - stored.maxAge;

            return stored.prompts.includes("login") || isTooOld;
        }
    }

    /** Spend a request on a drawn code of its consent, returning the client's redirect. */
    async #issue(
        party: Pick<OAuthClient, "registration">,
        stored: AuthorizationRequest,
        consent: OAuthConsent,
        active: Session,
        code: Awaited<ReturnType<typeof Credential.create>>,
        transaction: Transaction,
    ): Promise<string> {
        // store the code's digest in the person's scope, then spend the request
        const { objects, environment } = this.#options;
        await objects.mutate(
            objects.as(authorizationCode),
            {
                id: RequestId.create(environment),
                calls: [
                    authorizationCode.call("create", {
                        ...authorizationCode.in(consent.scope),
                        digest: code.digest,
                        consent: oauthConsent.reference(consent.scope, consent.id),
                        session: Session.reference(active),
                        isSessionEnding:
                            stored.redirectUri === this.#options.universe.mobileRedirect &&
                            active.createdAt >= stored.createdAt,
                        redirectUri: stored.redirectUri,
                        scopes: stored.scopes,
                        nonce: stored.nonce,
                        codeChallenge: stored.codeChallenge,
                        resource: stored.resource,
                        status: "issued",
                        expiresAt: environment.clock.now() + CODE_MILLISECONDS,
                    }),
                ],
            },
            { transaction },
        );
        await this.#spend(stored, transaction);

        // open the person's session at the space of an installation's origin
        if (party.registration.kind === "installation") {
            const { origin, space: address } = party.registration;
            const view = transaction.view();
            const visited = await new Directory(view).find(space, address);
            await SpaceSession.open(
                objects,
                view,
                {
                    user: user.identifier(active.scope),
                    space: present(visited, `the space '${address}'`).id,
                    credential: active.id,
                    origin,
                },
                transaction,
            );
        }

        return this.#location(stored, { code: code.secret });
    }

    /** Return an OAuth refusal of a request to its redirect, passing on any other failure. */
    #refuse(stored: Pick<AuthorizationRequest, "redirectUri" | "state">, error: unknown): Response {
        // pass on a failure that is no OAuth refusal
        if (!OAuthError.is(error)) {
            throw error;
        }
        const { message } = this.#log(error);

        return found(
            this.#location(stored, {
                error: OAUTH_ERROR_CODES[error.reason],
                error_description: message,
            }),
        );
    }

    /** Address a request's redirect with an answer, its state and the issuer (RFC 9207). */
    #location(
        stored: Pick<AuthorizationRequest, "redirectUri" | "state">,
        answer: Readonly<Record<string, string>>,
    ): string {
        // add the answer, the client's state and the issuer
        const url = new URL(stored.redirectUri);
        for (const [name, value] of Object.entries(answer)) {
            url.searchParams.set(name, value);
        }
        if (stored.state !== null) {
            url.searchParams.set("state", stored.state);
        }
        url.searchParams.set("iss", this.#options.issuer);

        return url.href;
    }
}

/** The stored authorization requests a consent view reads and decides (Ory Hydra's). */
export class AuthorizationRequestEndpoint {
    /** The authorization endpoint storing and deciding the requests. */
    readonly #authorization: AuthorizationEndpoint;
    /** The origins a decision may come from. */
    readonly #context: Promise<Pick<AuthContext, "isTrustedOrigin">>;

    /** Answer a consent view through the authorization endpoint. */
    constructor(
        authorization: AuthorizationEndpoint,
        context: Promise<Pick<AuthContext, "isTrustedOrigin">>,
    ) {
        this.#authorization = authorization;
        this.#context = context;
    }

    /** Read a stored request by its reference, or decide it as the signed-in person. */
    async fetch(request: Request): Promise<Response> {
        // read the request's client, scopes and whether to sign in first
        if (request.method === "GET") {
            const requestUri = requireQuery(request, "request_uri");
            const review = await this.#authorization.review(requestUri, request.headers);

            return Response.json(
                AuthorizationRequestReview.parse({
                    client: { id: review.party.clientId, name: review.party.name },
                    scopes: review.request.scopes,
                    isLoginDue: review.isLoginDue,
                    grant: review.due,
                    packageId: review.request.packageId,
                    space: review.space,
                    requester: review.requester,
                    permission: review.request.denial?.permission ?? null,
                }),
            );
        }
        // decide it from a trusted origin, answering where the browser goes next
        else if (request.method === "POST") {
            await requireOrigin(request, this.#context);
            const { requestUri, decision } = await requireBody(
                request,
                AuthorizationRequestDecision,
            );
            const location = await this.#authorization.decide(
                requestUri,
                request.headers,
                decision,
            );

            return Response.json(AuthorizationRequestOutcome.parse({ location }));
        }

        return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
    }
}

/** The headers of an answer to a page load: never cached, never framed, so no page can probe it. */
export const PAGE_LOAD_HEADERS = {
    "cache-control": "no-store",
    "content-security-policy": "frame-ancestors 'none'",
} as const;

/** Report whether a request is a top-level page load, by the fetch metadata a browser sends. */
export function isPageLoad(request: Request): boolean {
    const mode = request.headers.get("sec-fetch-mode");
    const destination = request.headers.get("sec-fetch-dest");

    return request.method === "GET" && mode === "navigate" && destination === "document";
}

/** Require a top-level page load, refusing a call, a framed load, or one without fetch metadata. */
export function requireNavigation(request: Request): void {
    if (!isPageLoad(request)) {
        throw AccountError.of("ORIGIN_DENIED", "request is forbidden: it is not a page load");
    }
}

/** Require a request from a trusted origin or the same origin, refusing other sites. */
export async function requireOrigin(
    request: Request,
    context: Promise<Pick<AuthContext, "isTrustedOrigin">>,
): Promise<void> {
    // trust the origin, else a same-origin fetch site
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    const isTrusted =
        origin === null ? site === "same-origin" : (await context).isTrustedOrigin(origin);

    // refuse an untrusted origin
    if (!isTrusted && origin !== null) {
        throw AccountError.of(
            "ORIGIN_DENIED",
            `request is forbidden: came with origin '${origin}'`,
        );
    }
    // refuse another fetch site
    else if (!isTrusted && site !== null) {
        throw AccountError.of(
            "ORIGIN_DENIED",
            `request is forbidden: came with fetch site '${site}'`,
        );
    }
    // refuse a request with neither
    else if (!isTrusted) {
        throw AccountError.of(
            "ORIGIN_DENIED",
            "request is forbidden: came with neither an origin nor a fetch site",
        );
    }
}

/** Read a query parameter a request needs, refusing a request without it. */
export function requireQuery(request: Request, name: string): string {
    // refuse an absent or empty parameter
    const value = new URL(request.url).searchParams.get(name);
    if (value === null || value === "") {
        throw AccountError.of("QUERY_PARAMETER_REQUIRED", `query parameter '${name}' is required`);
    }

    return value;
}

/** Read a request's JSON body by its schema, refusing one that is no JSON or does not match. */
export async function requireBody<Body>(
    request: Request,
    shape: schema.Schema<Body>,
): Promise<Body> {
    // read the body as JSON
    const body: unknown = await request.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) {
            throw AccountError.of("BODY_INVALID", "request body is invalid: is not JSON");
        }
        throw error;
    });
    const parsed = shape.safeParse(body);
    if (!parsed.success) {
        throw AccountError.of("BODY_INVALID", "request body is invalid: does not match its schema");
    }

    return parsed.data;
}

/** Redeem an authorization code for the person's tokens, with its verifier (RFC 6749 4.1.3). */
export function codeGrant(
    options: Pick<AuthorizationOptions, "database" | "objects" | "environment" | "universe">,
): GrantType {
    return async ({ body, headers }) => {
        // authenticate the client and read the request
        const { database, objects, environment } = options;
        const { party, asked } = await ClientAuthentication.grant(
            { body, headers },
            "authorization_code",
            CodeRequest,
            options,
        );

        // spend the code, then refuse another redirect than it was issued for
        const { row, consent } = await AuthorizationCode.redeem(
            asked.code,
            party.clientId,
            options,
        );
        const challenge = await Pkce.challenge(asked.code_verifier, environment.crypto);
        if (asked.redirect_uri !== row.redirectUri) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "redirect_uri is invalid: does not match the code's",
            );
        }
        // refuse a verifier its challenge does not commit to (RFC 7636 4.6)
        else if (challenge !== row.codeChallenge) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "code verifier is invalid: does not match its challenge",
            );
        }
        // refuse another package than the authorized one
        else if (asked.resource !== undefined && asked.resource !== row.resource) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${asked.resource}' is invalid: was not authorized`,
            );
        }

        // describe the person through the session that consented, refusing one that ended
        const resource = row.resource ?? undefined;
        const consented = row.session;
        if (consented === null) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "grant is invalid: the session that consented ended",
            );
        }
        const authentication = await AccountAuthentication.person(
            database,
            { userId: consent.scope, clientId: party.clientId, sessionId: consented.id },
            TokenResource.audience(resource, options.universe),
            environment.clock.now(),
        );

        // bind the token of an installation's origin to its space, which alone exchanges it
        const { registration } = party;
        const bound =
            registration.kind === "installation"
                ? await new Directory(database.snapshot()).find(space, registration.space)
                : undefined;
        if (registration.kind === "installation" && bound === undefined) {
            throw OAuthError.of("GRANT_INVALID", "grant is invalid: the client's space is gone");
        }
        const { credential } = authentication;

        // describe a phone's person through its client, as the session of its sign-in ends here
        const isMobile = row.redirectUri === options.universe.mobileRedirect;
        const described = isMobile
            ? AccountAuthentication.client(
                  {
                      userId: consent.scope,
                      clientId: party.clientId,
                      assurance: credential.assurance,
                      contacts: authentication.caller.contacts ?? [],
                  },
                  Number.POSITIVE_INFINITY,
                  TokenResource.audience(resource, options.universe),
                  environment.clock.now(),
              )
            : bound === undefined
              ? authentication
              : { ...authentication, credential: { ...credential, scope: bound.id } };

        return async (transaction) => {
            // end a session that opened for the phone's sign-in alone
            if (row.isSessionEnding) {
                const person = principal.user.reference(Scope.universe.id, consent.scope);
                const signedIn = { scope: consent.scope, id: consented.id, user: person };
                await Session.revoke(objects, [signedIn], environment.clock.now(), transaction);
            }

            return {
                authentication: described,
                clientId: party.clientId,
                scopes: row.scopes,
                ...(resource === undefined ? {} : { resource }),
                consent: {
                    row: consent,
                    family: row.id,
                    ...(isMobile ? {} : { sessionId: consented.id }),
                    ...(row.nonce === null ? {} : { nonce: row.nonce }),
                },
            };
        };
    };
}

/** Send the browser on to a URL. */
function found(location: string): Response {
    return new Response(null, { status: FOUND, headers: { location } });
}
