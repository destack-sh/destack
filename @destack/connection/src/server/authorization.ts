import { Credential, principal } from "@destack/access";
import { Scope } from "@destack/sync";
import {
    type Decision,
    type MethodCallOf,
    type ObjectReconciliation,
    Report,
    type ResultOf,
} from "@destack/object";
import { Duration, present, schema } from "@destack/schema";
import type { Token } from "../credential/credential.ts";
import type { FamilyFailure } from "@destack/error";
import { ConnectionError, OAuthRefusal } from "../error/error.ts";
import { type Integration, integration, IntegrationIssuer } from "../object/integration.ts";
import {
    AuthorizationState,
    type AuthorizationRequest,
    authorizationRequest,
} from "../object/authorization-request.ts";
import {
    type AuthorizationGrant,
    type AuthorizationStart,
    AUTHORIZED,
    type Connection,
    connection,
    AUTHORIZED_CONDITION,
} from "../object/connection.ts";
import { Pkce } from "@destack/access/token";
import { DEVICE_CODE } from "../oauth/server.ts";
import { PERSON_KINDS, Runner, ConnectionCredential } from "./token.ts";

/** The seconds a device poll's interval grows by on each slow_down (RFC 8628 3.5). */
const SLOW_DOWN_SECONDS = 5;

/** The authorization of connections: browser pages, installations and device flows. */
export class ConnectionAuthorization {
    /** The tokens the authorizations obtain and store. */
    readonly #tokens: ConnectionCredential;

    /** Authorize connections through a token source. */
    constructor(tokens: ConnectionCredential) {
        this.#tokens = tokens;
    }

    /** Start authorizing a connection, or start a device authorization. */
    async start(
        context: MethodCallOf<typeof connection, "authorize", unknown>,
    ): Promise<AuthorizationStart> {
        // refuse a kind no person authorizes
        const target = context.target;
        const kind = target.protocol.kind;
        if (!PERSON_KINDS.has(kind)) {
            throw ConnectionError.of(
                "AUTHORIZATION_INVALID",
                `connection kind ${kind} is invalid: authorizes without a person`,
            );
        }

        // start a device authorization or a browser page
        return kind === "device-code"
            ? this.#startDevice(context)
            : this.#startPage(context, target);
    }

    /** Record a started authorization bound to its person and session, and a registered client. */
    async started(
        context: MethodCallOf<typeof connection, "authorize">,
    ): Promise<ResultOf<typeof connection, "authorize">> {
        // reference the client its registration created
        const target = context.target;
        const prepared = context.prepared;
        if (prepared.kind === "page" && prepared.registered !== null) {
            await context.updateStatus({ integration: prepared.registered });
        }

        // record the request as the person and session starting it
        const caller = requirePerson(context);
        const person = {
            parent: { id: target.id },
            user: principal.user.reference(
                Scope.universe.id,
                schema.identifier("user").parse(caller.userId),
            ),
            session: caller.session,
        };

        // store the request's state
        const request = ConnectionAuthorization.#request(prepared);
        await context.mutate(context.caller, [
            authorizationRequest.call("start", { ...person, ...request }),
        ]);

        return prepared.kind === "device"
            ? { url: prepared.url, userCode: prepared.userCode }
            : { url: prepared.url };
    }

    /** Exchange an authorization's redirect for the credential, stored before commit. */
    async exchange(
        context: MethodCallOf<typeof connection, "complete", unknown>,
    ): Promise<AuthorizationGrant> {
        // find the request by its state for the person and session that started it (RFC 9700 4.7)
        const target = context.target;
        const { parameters } = context.input;
        const request = await findRequest(context, target, parameters["state"]);
        const caller = requirePerson(context);
        if (request.user.id !== caller.userId || request.session !== caller.session) {
            throw ConnectionError.of(
                "SESSION_DENIED",
                "authorization is forbidden: starting session only",
            );
        }

        // record the installation the redirect names
        if (target.protocol.kind === "installation") {
            refuseError(parameters);
            const issued = await this.#tokens.issuer(context, target.integration);
            const subject = await issued.installation(parameters);

            return { request: request.id, subject, scopes: target.spec.scopes };
        }

        // require the issuer, no error and a code (RFC 9207 2.4, RFC 6749 4.1.2)
        const client = await this.#tokens.integration(context, target.integration);
        requireIssuer(client.integration, parameters["iss"]);
        refuseError(parameters);
        const code = parameters["code"];
        if (code === undefined) {
            throw ConnectionError.of(
                "AUTHORIZATION_INVALID",
                "authorization response is invalid: missing code",
            );
        }

        // exchange the code with the verifier
        const issued = await client.server.token({
            grant_type: "authorization_code",
            code,
            redirect_uri: present(request.redirectUri, "the request's redirect URI"),
            code_verifier: present(request.verifier, "the request's code verifier"),
            resource: target.spec.resource,
        });

        // store it, once nobody else has the account it is for
        const { token, account } = await this.#tokens.identify(context, target, issued);
        await this.#tokens.write(context, target, { token });

        return {
            request: request.id,
            scopes: token.scopes ?? target.spec.scopes,
            ...account,
            ...(token.expiresAt === undefined ? {} : { expiresAt: token.expiresAt }),
        };
    }

    /** Mark a connection authorized by its completed authorization and use the request up. */
    async complete(
        context: MethodCallOf<typeof connection, "complete">,
    ): Promise<ResultOf<typeof connection, "complete">> {
        // use the request up
        const target = context.target;
        const grant = context.prepared;
        await context.mutate(context.caller, [
            authorizationRequest.call("delete", { id: grant.request }),
        ]);

        // record the grant and when its token is renewed, an installation's first token being due now
        const { subject, title, expiresAt } = grant;
        const fields = {
            ...(target.protocol.kind === "installation"
                ? { renewAt: context.now }
                : {
                      storedAt: context.now,
                      renewAt: ConnectionCredential.renewal(expiresAt, context.now),
                  }),
            ...(subject === undefined ? {} : { subject }),
            ...(title === undefined ? {} : { title }),
            failures: 0,
            granted: grant.scopes,
            expiresAt: expiresAt ?? null,
        };

        // decide it authorized under the refresh condition
        const [observed] = await context.mutate(this.#tokens.self(context.now), [
            Report.call(connection, target, { decision: AUTHORIZED, fields }, AUTHORIZED_CONDITION),
        ]);

        return observed;
    }

    /** Poll a device authorization once (RFC 8628 3.4), returning its next poll or null. */
    async poll(
        reconciliation: ObjectReconciliation<typeof connection>,
        row: Connection,
        request: AuthorizationRequest,
    ): Promise<number | null> {
        // poll at the interval the server asked for
        const seconds = present(request.interval, "a device authorization's interval");
        const interval = Duration.milliseconds({ seconds });

        // ask for the token
        const client = await this.#tokens.integration(
            Runner.of(reconciliation.store),
            row.integration,
        );
        let answer: Token | FamilyFailure<"AUTHORIZATION_DENIED", OAuthRefusal>;
        try {
            answer = await client.server.token({
                grant_type: DEVICE_CODE,
                device_code: present(request.deviceCode, "the device code"),
            });
        } catch (error) {
            // wait while pending or slowed down
            if (!ConnectionError.is(error, "AUTHORIZATION_DENIED")) {
                throw error;
            }
            const refused = OAuthRefusal.code(error);
            if (refused === "authorization_pending") {
                return reconciliation.now + interval;
            } else if (refused === "slow_down") {
                return ConnectionAuthorization.#slowDown(
                    reconciliation,
                    request,
                    seconds + SLOW_DOWN_SECONDS,
                );
            }
            answer = error;
        }

        // settle the authorization with the answer, and renew the token before it expires
        await this.#settle(reconciliation, row, request, answer);

        return ConnectionError.is(answer, "AUTHORIZATION_DENIED")
            ? null
            : ConnectionCredential.renewal(answer.expiresAt, reconciliation.now);
    }

    /** Send a person to an installation or authorization page in a browser. */
    async #startPage(
        context: MethodCallOf<typeof connection, "authorize", unknown>,
        target: Connection,
    ): Promise<AuthorizationStart> {
        // require a redirect URI
        const redirectUri = context.input.redirectUri;
        if (redirectUri === undefined) {
            throw ConnectionError.of(
                "REDIRECT_URI_REQUIRED",
                "redirect URI is required: authorizing in a browser needs one",
            );
        }

        // send the person to an installation page with the state
        const { crypto, random } = context.environment;
        const state = AuthorizationState.create(target, random);
        if (target.protocol.kind === "installation") {
            const installed = await ConnectionCredential.find(context, target.integration);
            requireRedirect(installed, redirectUri);
            const url = installationPage(installed, state).href;

            return { kind: "installation", url, state, redirectUri };
        }

        // require a registered redirect URI
        const registered =
            target.integration === null
                ? await this.#register(context, target, redirectUri)
                : undefined;
        const client =
            registered === undefined
                ? await this.#tokens.integration(context, target.integration)
                : {
                      integration: registered,
                      server: this.#tokens.server(registered, undefined, context.now),
                  };
        requireRedirect(client.integration, redirectUri);

        // send the person to the authorization page with the state and the PKCE challenge
        const verifier = Pkce.verifier(random);
        const url = client.server.authorizationUrl({
            state,
            challenge: await Pkce.challenge(verifier, crypto),
            redirectUri,
            scopes: target.spec.scopes,
            resource: target.spec.resource,
        });
        const created =
            registered === undefined
                ? null
                : integration.reference(registered.scope, registered.id);

        return { kind: "page", url: url.href, state, verifier, redirectUri, registered: created };
    }

    /** Start a device authorization (RFC 8628 3.1) through the integration's server. */
    async #startDevice(
        context: MethodCallOf<typeof connection, "authorize", unknown>,
    ): Promise<AuthorizationStart> {
        // ask the integration's server for a device code
        const target = context.target;
        const client = await this.#tokens.integration(context, target.integration);
        const device = await client.server.authorizeDevice(
            target.spec.scopes,
            target.spec.resource,
        );

        return { kind: "device", ...device };
    }

    /** Register the client of a connection without an integration. */
    async #register(
        context: MethodCallOf<typeof connection, "authorize", unknown>,
        target: Connection,
        redirectUri: string,
    ): Promise<Integration> {
        // read the resource whose server registers the client
        const resource = present(
            target.spec.resource,
            "the resource of a connection without an integration",
        );

        // register at the scope that stores the integrations
        const scope = this.#tokens.isPrimary(context.chain)
            ? context.scope
            : present(context.chain[1], `the scope enclosing ${context.scope}`);

        return this.#tokens.register(scope, { resource, redirectUri }, context);
    }

    /** Keep a longer poll interval for later polls (RFC 8628 3.5), returning the next poll. */
    static async #slowDown(
        reconciliation: ObjectReconciliation<typeof connection>,
        request: AuthorizationRequest,
        seconds: number,
    ): Promise<number> {
        const runner = Runner.of(reconciliation.store);
        await runner.mutate(runner.self, [
            authorizationRequest.call("update", {
                ...authorizationRequest.target(request),
                interval: seconds,
            }),
        ]);

        return reconciliation.now + Duration.milliseconds({ seconds });
    }

    /** Use up a device authorization's request, then settle the connection. */
    async #settle(
        reconciliation: ObjectReconciliation<typeof connection>,
        row: Connection,
        request: AuthorizationRequest,
        answer: Token | FamilyFailure<"AUTHORIZATION_DENIED", OAuthRefusal>,
    ): Promise<void> {
        // use the request up
        const runner = Runner.of(reconciliation.store);
        await runner.mutate(runner.self, [
            authorizationRequest.call("delete", authorizationRequest.target(request)),
        ]);

        // record the refusal (RFC 8628 3.5)
        if (ConnectionError.is(answer, "AUTHORIZATION_DENIED")) {
            const refused = ConnectionAuthorization.#refusal(
                OAuthRefusal.code(answer),
                answer.message,
            );
            await this.#tokens.observe(runner, row, refused, {});
        }
        // store the token and mark the connection authorized, or say why the account is refused
        else {
            let identified: Awaited<ReturnType<ConnectionCredential["identify"]>>;
            try {
                identified = await this.#tokens.identify(runner, row, answer);
            } catch (error) {
                if (
                    !ConnectionError.is(error, "ACCOUNT_EXISTS") &&
                    !ConnectionError.is(error, "ACCOUNT_INVALID")
                ) {
                    throw error;
                }
                const { message } = error;
                const refused = { status: "false", reason: "Failing", message } as const;
                await this.#tokens.observe(runner, row, refused, {});

                return;
            }
            const { token, account } = identified;
            await this.#tokens.write(runner, row, { token });
            await this.#tokens.observe(runner, row, AUTHORIZED, {
                ...account,
                expiresAt: token.expiresAt ?? null,
                granted: token.scopes ?? row.spec.scopes,
                storedAt: runner.now,
                failures: 0,
            });
        }
    }

    /** Read the request fields a page, installation or device authorization start stores. */
    static #request(prepared: AuthorizationStart) {
        // store the page's state
        if (prepared.kind === "page") {
            const { kind, state, redirectUri, verifier } = prepared;

            return { kind, state, redirectUri, verifier };
        }
        // store an installation's state and redirect
        else if (prepared.kind === "installation") {
            const { kind, state, redirectUri } = prepared;

            return { kind, state, redirectUri };
        }
        // store a device's code and interval
        else {
            const { kind, deviceCode, interval } = prepared;

            return { kind, deviceCode, interval };
        }
    }

    /** Decide the refresh condition of a refused device poll (RFC 8628 3.5). */
    static #refusal(error: string | undefined, message: string): Decision {
        // the person denied it
        if (error === "access_denied") {
            return { status: "false", reason: "Denied", message };
        }
        // wait for a person to restart after an expired device code
        else if (error === "expired_token") {
            return { status: "unknown", reason: "Expired", message };
        }
        // fail any other refusal
        else {
            return { status: "false", reason: "Failing", message };
        }
    }
}

/** Require an authorization response's issuer to be the integration's (RFC 9207 2.4). */
function requireIssuer(named: Integration, issuer: string | undefined): void {
    const url = IntegrationIssuer.url(named.issuer);
    if (
        (issuer !== undefined && issuer !== url) ||
        (issuer === undefined && named.endpoints.isIssuerReturned)
    ) {
        throw ConnectionError.of(
            "AUTHORIZATION_INVALID",
            `authorization response is invalid: expected issuer '${url}', got '${issuer ?? "none"}'`,
        );
    }
}

/** Refuse an authorization server's error redirect (RFC 6749 4.1.2.1). */
function refuseError(parameters: Readonly<Record<string, string>>): void {
    if (parameters["error"] !== undefined) {
        throw OAuthRefusal.of(parameters["error"], parameters["error_description"]);
    }
}

/** Require a redirect URI an integration registered. */
function requireRedirect(registered: Integration, redirectUri: string): void {
    if (!registered.redirectUris.includes(redirectUri)) {
        throw ConnectionError.of(
            "REDIRECT_URI_INVALID",
            `redirect URI '${redirectUri}' is invalid: not registered for integration '${registered.clientId}'`,
        );
    }
}

/** Write an integration's installation page, returning to the redirect with the state. */
function installationPage(installed: Integration, state: string): URL {
    // require the installation page and return to it with the state
    const page = installed.endpoints.installation;
    if (page === undefined) {
        throw ConnectionError.of(
            "INSTALLATION_PAGE_NOT_FOUND",
            `installation page of integration '${installed.clientId}' not found`,
        );
    }
    const url = new URL(page);
    url.searchParams.set("state", state);

    return url;
}

/** Read the person calling and the credential they call with, refusing any other caller. */
function requirePerson(
    context: MethodCallOf<typeof connection, "authorize" | "complete", unknown>,
): {
    readonly userId: string;
    readonly session: string;
} {
    const { subject, credential } = context.caller;
    if (!principal.user.is(subject) || credential === undefined) {
        throw ConnectionError.of(
            "SESSION_DENIED",
            "connection authorization is forbidden: a person must authorize it while signed in",
        );
    }

    return { userId: subject.id, session: Credential.key(credential) };
}

/** Find a connection's pending browser authorization by its state. */
async function findRequest(
    context: MethodCallOf<typeof connection, "complete", unknown>,
    target: Connection,
    state: string | undefined,
): Promise<AuthorizationRequest> {
    const [request] =
        state === undefined
            ? []
            : await context
                  .reveal(authorizationRequest)
                  .findMany({ where: { parent: { id: target.id }, state } });
    if (request === undefined) {
        throw ConnectionError.of(
            "AUTHORIZATION_NOT_FOUND",
            "pending authorization for this state not found",
        );
    }

    return request;
}
