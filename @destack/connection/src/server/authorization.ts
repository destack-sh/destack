import { Credential, principal } from "@destack/access";
import { type ObjectReference, Scope, Subject } from "@destack/sync";
import {
    type Decision,
    type MethodCallOf,
    type ObjectReconciliation,
    Report,
    type ResultOf,
} from "@destack/object";
import { canonicalize, Duration, present, schema } from "@destack/schema";
import type { Token } from "../credential/credential.ts";
import type { FamilyFailure } from "@destack/error";
import { ConnectionError, OAuthRefusal } from "../error/error.ts";
import {
    type Integration,
    integration,
    IntegrationIssuer,
    type Registration,
} from "../object/integration.ts";
import { AuthorizationRequest, authorizationRequest } from "../object/authorization-request.ts";
import {
    EXPIRED,
    ACCOUNT_DEFINITION,
    type AuthorizationGrant,
    type AuthorizationPage,
    type AuthorizationStart,
    AUTHORIZED,
    PENDING,
    Connection,
    connection,
    type ConnectionProvider,
    type ConnectionStart,
    AUTHORIZED_CONDITION,
} from "../object/connection.ts";
import { Pkce } from "@destack/access/token";
import { DEVICE_CODE } from "../oauth/server.ts";
import { PERSON_KINDS, Runner, ConnectionCredential, SUPPLIED_KINDS } from "./token.ts";

/** The seconds a device poll's interval grows by on each slow_down (RFC 8628 3.5). */
const SLOW_DOWN_SECONDS = 5;

/** The connection that a person authorizes, stored or new. */
type AuthorizationTarget = Pick<Connection, "id" | "scope" | "spec" | "integration"> &
    Partial<Pick<Connection, "title">>;

/** A call that starts an authorization. */
type AuthorizationCall = MethodCallOf<typeof connection, "authorize" | "connect", unknown>;

/** The authorization of connections: browser pages, installations and device flows. */
export class ConnectionAuthorization {
    /** The tokens the authorizations obtain and store. */
    readonly #tokens: ConnectionCredential;

    /** Authorize connections through a token source. */
    constructor(tokens: ConnectionCredential) {
        this.#tokens = tokens;
    }

    /** Find the client of a new connection, and start its authorization unless it has a key. */
    async connect(
        context: MethodCallOf<typeof connection, "connect", unknown>,
    ): Promise<ConnectionStart> {
        // find the integration
        const { spec, provider, redirectUri, material } = context.input;
        const reference = provider === undefined ? null : await this.#provider(context, provider);

        // refuse an API that the integration does not list
        if (reference !== null) {
            const account = { integration: reference, spec };
            await this.#tokens.requireResource(context, account, spec.resource);
        }
        const id = connection.generateId(context.environment);
        const created = { id, isWaiting: false, integration: reference };

        // take a key without a sign-in
        if (material !== undefined) {
            return { ...created, authorization: null };
        }

        // list the accounts of the same API that sign in the same way
        const accounts = await context.read(connection.table).findMany({
            where: {
                scope: context.scope,
                definitionPackageId: connection.package.id,
                definitionName: ACCOUNT_DEFINITION,
                deletedAt: { isNull: true },
            },
        });
        const needed = canonicalize([spec.resource, spec.protocol]);
        const similar = accounts.filter(
            (each) => canonicalize([each.spec.resource, each.spec.protocol]) === needed,
        );

        // reuse the client that one of them registered, unless a provider is given
        const client =
            reference ?? (await ConnectionAuthorization.#registered(context, similar, redirectUri));

        // reuse a connection that waits for the same sign-in of the caller
        const { subject } = context.caller;
        const waiting = similar.find(
            (each) =>
                subject !== undefined &&
                Subject.same(each.owner, subject) &&
                each.subject === null &&
                each.storedAt === null &&
                canonicalize(each.integration) === canonicalize(client),
        );
        const target = {
            id: waiting?.id ?? id,
            scope: context.scope,
            spec,
            integration: client,
        };

        // start its authorization
        const { scopes } = spec;
        const authorization = await this.start(context, target, { redirectUri, scopes });
        const registered = authorization.kind === "page" ? authorization.registered : null;

        return {
            id: target.id,
            isWaiting: waiting !== undefined,
            integration: client ?? registered,
            authorization,
        };
    }

    /** Create a connection with its key or authorization. */
    async create(
        context: MethodCallOf<typeof connection, "connect">,
    ): Promise<ResultOf<typeof connection, "connect">> {
        // create the connection
        const { scope } = context;
        const { spec, title, material } = context.input;
        const { id, isWaiting, integration: client, authorization } = context.prepared;
        if (!isWaiting) {
            await context.mutate(context.caller, [
                connection.call("create", {
                    scope,
                    id,
                    name: id,
                    definitionPackageId: connection.package.id,
                    definitionVersion: connection.package.version,
                    definitionName: ACCOUNT_DEFINITION,
                    spec,
                    ...(client === null ? {} : { integration: client }),
                }),
            ]);
        }

        // store the key
        if (material !== undefined) {
            await this.#tokens.write(context, { id }, { material });
            const row = present(
                await context.read(connection.table).findFirst({ where: { id } }),
                "the new connection",
            );
            const fields = {
                storedAt: context.now,
                renewAt: context.now,
                ...(title === undefined ? {} : { title }),
            };
            const isReady = SUPPLIED_KINDS.has(spec.protocol.kind);
            await context.mutate(this.#tokens.self(context.now), [
                Report.call(
                    connection,
                    row,
                    { ...(isReady ? { decision: AUTHORIZED } : {}), fields },
                    AUTHORIZED_CONDITION,
                ),
            ]);

            return { id };
        }

        // record the authorization
        const started = present(authorization, "the authorization of a connection without a key");
        const page = await this.#record(context, id, started, spec.scopes);

        return { id, ...page };
    }

    /** Start authorizing a connection, or start a device authorization. */
    async start(
        context: AuthorizationCall,
        target: AuthorizationTarget,
        options: { readonly redirectUri: string | undefined; readonly scopes: readonly string[] },
    ): Promise<AuthorizationStart> {
        // refuse a kind no person authorizes
        const kind = target.spec.protocol.kind;
        if (!PERSON_KINDS.has(kind)) {
            throw ConnectionError.of(
                "AUTHORIZATION_INVALID",
                `connection kind ${kind} is invalid: authorizes without a person`,
            );
        }

        // start a device authorization or a browser page
        return kind === "device-code"
            ? this.#startDevice(context, target, options.scopes)
            : this.#startPage(context, target, options);
    }

    /** List the scopes of a new authorization: the current and further ones. */
    static scopes(row: Connection, further: readonly string[]): string[] {
        // take the granted scopes of an account, and also the declared ones of a package
        const isGranted = Connection.isAccount(row) && row.storedAt !== null;
        const current = isGranted ? row.granted : [...row.spec.scopes, ...row.granted];

        return [...new Set([...current, ...further])];
    }

    /** Find the client that a connection registered for a redirect page, null without one. */
    static async #registered(
        context: MethodCallOf<typeof connection, "connect", unknown>,
        connections: readonly Connection[],
        redirectUri: string | undefined,
    ): Promise<ObjectReference | null> {
        // read the clients of the connections
        const references = connections.flatMap((each) => each.integration ?? []);
        const clients = await context.read(integration.table).findMany({
            where: {
                id: { in: references.map((each) => integration.identifier(each.id)) },
                registration: "dynamic",
            },
        });

        // take one that returns to the page
        const client = clients.find(
            (each) => redirectUri !== undefined && each.redirectUris.includes(redirectUri),
        );

        return client === undefined ? null : integration.reference(client.scope, client.id);
    }

    /** Find the integration of a publisher at an authorization server. */
    async #provider(
        context: MethodCallOf<typeof connection, "connect", unknown>,
        provider: ConnectionProvider,
    ): Promise<ObjectReference> {
        const reference = await this.#tokens.resolve(context, provider);
        if (reference === null) {
            throw ConnectionError.of(
                "INTEGRATION_NOT_FOUND",
                `integration of '@${provider.handle}' at '${provider.issuer}' not found`,
            );
        }

        return reference;
    }

    /** Record a started authorization bound to its person and session, and a registered client. */
    async authorize(
        context: MethodCallOf<typeof connection, "authorize">,
    ): Promise<ResultOf<typeof connection, "authorize">> {
        // reference the client its registration created
        const target = context.target;
        const prepared = context.prepared;
        if (prepared.kind === "page" && prepared.registered !== null) {
            await context.updateStatus({ integration: prepared.registered });
        }

        // wait for the person again, due at once, unless the connection still works
        if (!Connection.isLeasable(target, context.now)) {
            const report = { decision: PENDING, fields: { renewAt: context.now } };
            await context.mutate(this.#tokens.self(context.now), [
                Report.call(connection, target, report, AUTHORIZED_CONDITION),
            ]);
        }

        // record the authorization
        const scopes = ConnectionAuthorization.scopes(target, context.input.scopes);

        return await this.#record(context, target.id, prepared, scopes);
    }

    /** Record an authorization for its person and session, and return its page. */
    async #record(
        context: MethodCallOf<typeof connection, "authorize" | "connect">,
        id: Connection["id"],
        prepared: AuthorizationStart,
        scopes: readonly string[],
    ): Promise<AuthorizationPage> {
        // record the request as the person and session starting it
        const caller = requirePerson(context);
        const person = {
            parent: { id },
            scopes: [...scopes],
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
        if (target.spec.protocol.kind === "installation") {
            refuseError(parameters);
            const issued = await this.#tokens.issuer(context, target.integration);
            const subject = await issued.installation(parameters);
            const provider = await ConnectionCredential.find(context, target.integration);

            return {
                request: request.id,
                connection: target.id,
                subject,
                title: target.title ?? provider.title,
                scopes: request.scopes,
            };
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

        // store it in the connection that has the account
        const { token, account, id } = await this.#tokens.identify(
            context,
            target,
            issued,
            request,
        );
        await this.#tokens.write(context, { id }, { token });

        return {
            request: request.id,
            connection: id,
            scopes: token.scopes ?? request.scopes,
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
        const isSecond = grant.connection !== target.id;
        await context.mutate(context.caller, [
            authorizationRequest.call("delete", { id: grant.request }),
        ]);

        // record the grant and when its token is renewed, an installation's first token being due now
        const { subject, title, expiresAt } = grant;
        const fields = {
            ...(target.spec.protocol.kind === "installation"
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
        const row = isSecond
            ? present(
                  await context
                      .read(connection.table)
                      .findFirst({ where: { id: grant.connection } }),
                  "the connection of the account",
              )
            : target;
        const [result] = await context.mutate(this.#tokens.self(context.now), [
            Report.call(connection, row, { decision: AUTHORIZED, fields }, AUTHORIZED_CONDITION),
        ]);

        // delete the second connection of an account
        if (isSecond) {
            await context.mutate(context.caller, [
                connection.call("delete", { scope: target.scope, id: target.id }),
            ]);
        }

        return result;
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
        context: AuthorizationCall,
        target: AuthorizationTarget,
        {
            redirectUri,
            scopes,
        }: { readonly redirectUri: string | undefined; readonly scopes: readonly string[] },
    ): Promise<AuthorizationStart> {
        // require a redirect URI
        if (redirectUri === undefined) {
            throw ConnectionError.of(
                "REDIRECT_URI_REQUIRED",
                "redirect URI is required: authorizing in a browser needs one",
            );
        }

        // send the person to an installation page with the state
        const { crypto, random } = context.environment;
        const state = AuthorizationRequest.state(target, random);
        if (target.spec.protocol.kind === "installation") {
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
            scopes,
            resource: target.spec.resource,
            ...(target.title === undefined || target.title === null
                ? {}
                : { loginHint: target.title }),
        });
        const created =
            registered === undefined
                ? null
                : integration.reference(registered.scope, registered.id);

        return { kind: "page", url: url.href, state, verifier, redirectUri, registered: created };
    }

    /** Start a device authorization (RFC 8628 3.1) through the integration's server. */
    async #startDevice(
        context: AuthorizationCall,
        target: AuthorizationTarget,
        scopes: readonly string[],
    ): Promise<AuthorizationStart> {
        // ask the integration's server for a device code
        const client = await this.#tokens.integration(context, target.integration);
        const device = await client.server.authorizeDevice(scopes, target.spec.resource);

        return { kind: "device", ...device };
    }

    /** Register the client of a connection without an integration. */
    async #register(
        context: AuthorizationCall,
        target: AuthorizationTarget,
        redirectUri: string,
    ): Promise<Registration & Pick<Integration, "scope" | "id">> {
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
                identified = await this.#tokens.identify(runner, row, answer, request);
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
            const { token, account, id } = identified;
            await this.#tokens.write(runner, { id }, { token });
            await this.#tokens.observe(runner, { id }, AUTHORIZED, {
                ...account,
                expiresAt: token.expiresAt ?? null,
                granted: token.scopes ?? request.scopes,
                storedAt: runner.now,
                failures: 0,
            });

            // delete the second connection of an account
            if (id !== row.id) {
                await runner.mutate(runner.self, [
                    connection.call("delete", connection.target(row)),
                ]);
            }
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
            return { status: "unknown", reason: EXPIRED, message };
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
function requireRedirect(registered: Registration, redirectUri: string): void {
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
    context: MethodCallOf<typeof connection, "authorize" | "complete" | "connect", unknown>,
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
