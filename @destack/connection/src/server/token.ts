import { ReplicaSet, type Call, RequestId, type ObjectReference, Subject } from "@destack/sync";
import type { Environment } from "@destack/environment";
import type { IntegrationWebhookServer } from "./webhook.ts";
import { ObjectRemote } from "@destack/object/client";
import {
    type Decision,
    Egress,
    Report,
    type MethodCall,
    type ResultsOf,
    type Fetch,
    ListPage,
} from "@destack/object";
import type { ServerContext } from "@destack/object/workload";
import { Account, account, claim, space } from "@destack/account/object";
import connectionPackage, { CONNECTION_INSTALLATION } from "../package.ts";
import { Row, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import {
    canonicalize,
    Identifier,
    type JsonObject,
    type JsonValue,
    present,
    schema,
} from "@destack/schema";
import { Credential, Token, type TokenIdentity } from "../credential/credential.ts";
import type { Watch } from "../object/watch.ts";
import type { AuthorizationRequest } from "../object/authorization-request.ts";
import type { ConnectionProtocolKind } from "../declare/protocol.ts";
import { ConnectionError, OAuthRefusal } from "../error/error.ts";
import {
    type AuthorizationClient,
    AuthorizationServer,
    JWT_BEARER,
    TOKEN_EXCHANGE,
} from "../oauth/server.ts";
import { AuthorizationProxy } from "./proxy.ts";
import {
    type Integration,
    integration,
    IntegrationIssuer,
    Registration,
} from "../object/integration.ts";
import { REPORT_ID, REPORT_TOKEN } from "../object/receiver.ts";
import { IssuedInstallation, Issuer } from "../object/issuer.ts";
import {
    EXPIRED,
    ACCESS_TOKEN_TYPE,
    AUTHORIZED,
    Connection,
    type ConnectionLease,
    connection,
    AUTHORIZED_CONDITION,
} from "../object/connection.ts";
import { Assertion } from "../oauth/assertion.ts";
import { SecretReading } from "@destack/resource";
import { secret, vault } from "@destack/vault/object";
import type { ObjectStore } from "@destack/object/server";
import { AccessContext, Caller, InstallationId, principal } from "@destack/access";

/** How long before expiry an access token is refreshed: a minute. */
export const REFRESH_MARGIN = 60_000;

/** The kinds whose credential is material their owner supplied, sent as it is. */
export const SUPPLIED_KINDS: ReadonlySet<ConnectionProtocolKind> = new Set([
    "key",
    "signature",
    "sigv4",
    "mtls",
]);

/** The kinds a person authorizes, whose tokens refresh once granted. */
export const PERSON_KINDS: ReadonlySet<ConnectionProtocolKind> = new Set([
    "authorization-code",
    "installation",
    "device-code",
]);

/** What connections' tokens are obtained, kept and read with. */
export interface ConnectionCredentialOptions {
    /** Connection's own installation, the consumer of its vault. */
    readonly consumer: Subject;
    /** The space that connections run in, which observes them. */
    readonly space: Subject;
    /** The vault bound as the installation's credentials, keeping every credential and secret. */
    readonly vault: ObjectReference;
    /** Send requests to authorization servers. */
    readonly fetch: Fetch;
    /** Connect to the store of a package at an address through the host's egress. */
    readonly connect: ServerContext["connect"];
    /** The webhooks of the integrations. */
    readonly reports: Pick<IntegrationWebhookServer, "digest">;
    /** The environment the installation runs in. */
    readonly environment: Environment;
}

/** An integration as its connections' client: here with the secret, or through its home. */
export interface IntegrationClient {
    /** The integration. */
    readonly integration: Integration;
    /** The authorization server as the client: here with the secret, or through its home. */
    readonly server: AuthorizationClient;
}

/** What runs a token source's reads and vault calls: a call, a settlement, or the store. */
export type Runner = Pick<MethodCall, "now" | "self" | "environment"> &
    Pick<Snapshot, "read"> & {
        /** Read through a method as a caller. */
        readonly query: <Result>(caller: AccessContext, call: Call<Result>) => Promise<Result>;
        /** Run calls as a caller. */
        readonly mutate: <const Calls extends readonly Call[]>(
            caller: AccessContext,
            calls: Calls,
        ) => Promise<ResultsOf<Calls>>;
    };

/** The runners of a token source's work outside calls. */
export const Runner = {
    /** Run as a store's principal now, each call batch its own request. */
    of(
        store: Pick<ObjectStore, "environment" | "principal" | "database" | "query" | "mutate">,
    ): Runner {
        const now = store.environment.clock.now();
        const live = store.database.snapshot();

        return {
            now,
            environment: store.environment,
            self: AccessContext.of(Caller.of(store.principal), now),
            read: (table) => live.read(table),
            query: (caller, call) => store.query(caller, call),
            mutate: (caller, calls) =>
                store.mutate(caller, { id: RequestId.create(store.environment), calls }),
        };
    },
};

/** The owner of a vault secret: a connection, or an integration with its client secret. */
const SecretOwner = schema.union([
    schema.identifier("connection"),
    schema.identifier("integration"),
]);

/** A page of an account's integrations. */
const IntegrationPage = ListPage.schema(schema.json());

/** The identifier of a client that a home registered. */
const REGISTERED = schema.looseObject({ id: schema.identifier("integration") });

/** The longest wait for the answer to a report, in milliseconds. */
const SEND_TIMEOUT = 10_000;

/** The answer of a connection to a report. */
const REPORTED = schema.looseObject({ isWatched: schema.boolean() });

/** Read an integration as another home answers it. */
function readIntegration(answer: JsonValue): Integration {
    return Table.record(integration.table, Row.parse(answer));
}

/** Connections' tokens: refreshed by the controller, kept in the vault, read by leases. */
export class ConnectionCredential {
    /** The consumer, space, vault and network the tokens come through. */
    readonly options: ConnectionCredentialOptions;

    /** Serve connections' tokens with the options. */
    constructor(options: ConnectionCredentialOptions) {
        this.options = options;
    }

    /** Read when a token is next renewed, a margin before it expires. */
    static renewal(expiresAt: number | undefined, now: number): number | null {
        // renew halfway through a token living shorter than the margin
        return expiresAt === undefined
            ? null
            : expiresAt - Math.min(REFRESH_MARGIN, (expiresAt - now) / 2);
    }

    /** Derive the vault secret of a connection or integration from its identifier. */
    static secret(id: string): Identifier<"secret"> {
        const owner = SecretOwner.parse(id);

        return Identifier.derive("secret", Identifier.uuid(owner));
    }

    /** Store a connection's or integration's secret in the vault as the consumer. */
    async put(runner: Runner, id: string, value: string): Promise<void> {
        await runner.mutate(this.#consumer(runner), [
            vault.call("put", {
                ...this.#vault,
                secret: ConnectionCredential.secret(id),
                name: id,
                value: { encoding: "text", value },
            }),
        ]);
    }

    /** Read a connection's or integration's secret from the vault as the consumer. */
    async readSecret(runner: Runner, id: string): Promise<string> {
        // read the secret's current version through the vault as the consumer
        const target = secret.target({
            scope: this.options.vault.scope,
            id: ConnectionCredential.secret(id),
        });
        const reading = SecretReading.parse(
            await runner.query(this.#consumer(runner), secret.call("access", target)),
        );

        return SecretReading.text(reading);
    }

    /** Remove a connection's or integration's secret from the vault as the consumer. */
    async remove(runner: Runner, id: string): Promise<void> {
        await runner.mutate(this.#consumer(runner), [
            vault.call("remove", {
                ...this.#vault,
                secret: ConnectionCredential.secret(id),
            }),
        ]);
    }

    /** Act as the consumer of the vault, at the runner's time. */
    #consumer(runner: Runner): AccessContext {
        return AccessContext.of(Caller.of(this.options.consumer), runner.now);
    }

    /** Address the vault. */
    get #vault() {
        const { scope, id } = this.options.vault;

        return vault.target({ scope, id: vault.identifier(id) });
    }

    /** Act as the space connections run in. */
    self(now: number): AccessContext {
        return AccessContext.of(Caller.of(this.options.space), now);
    }

    /** Lease an authorized connection's protocol and current credential. */
    async lease(runner: Runner, row: Connection): Promise<ConnectionLease> {
        // require an authorized connection, or one whose live token fails to refresh
        if (!Connection.isLeasable(row, runner.now)) {
            throw ConnectionError.of(
                "CONNECTION_BLOCKED",
                `cannot use connection '${row.id}': not authorized`,
            );
        }
        const credential = await this.current(runner, row, runner.now);

        return { protocol: row.spec.protocol, credential, resource: row.spec.resource };
    }

    /** Read a connection's credential, refusing one without a token or with a lapsed one. */
    async current(runner: Runner, row: Connection, now: number): Promise<Credential> {
        // refuse a connection whose controller has yet to obtain its first token
        if (row.storedAt === null) {
            throw ConnectionError.of(
                "TOKEN_UNAVAILABLE",
                `connection '${row.id}' token is unavailable: its controller will obtain it`,
            );
        }

        // refuse a lapsed token, which the controller refreshes before it expires
        const credential = await this.read(runner, row);
        const expiresAt = credential.token?.expiresAt;
        if (expiresAt !== undefined && expiresAt <= now) {
            throw ConnectionError.of(
                "TOKEN_UNAVAILABLE",
                `connection '${row.id}' token is unavailable: expired, and its controller will refresh it`,
            );
        }

        return credential;
    }

    /** Read a connection's stored credential from the vault. */
    async read(runner: Runner, row: { readonly id: string }): Promise<Credential> {
        return Credential.read(await this.readSecret(runner, row.id));
    }

    /** Read an integration as client: here with its vault's secret, or through its home. */
    async integration(
        runner: Runner,
        reference: ObjectReference | null,
    ): Promise<IntegrationClient> {
        // read it here, or at its home until this space has its replica
        const isHere = await ConnectionCredential.isStored(runner, reference);
        const isForeign =
            !isHere &&
            reference !== null &&
            space.identifies(reference.scope) &&
            reference.scope !== this.options.consumer.scope;
        const row = isForeign
            ? readIntegration(
                  await this.#home(reference.scope).call(
                      reference.scope,
                      integration.call("get", {
                          scope: reference.scope,
                          id: integration.identifier(reference.id),
                      }),
                  ),
              )
            : await ConnectionCredential.find(runner, reference);

        // request the tokens of an integration at its home, which has its secret
        if (isForeign || (await ReplicaSet.isReplicated(runner, row.scope, integration.table))) {
            const home = await ConnectionCredential.#homeOf(runner, row.scope);

            return {
                integration: row,
                server: new AuthorizationProxy(
                    row,
                    integration.reference(row.scope, row.id),
                    this.#home(home),
                    this.options.fetch,
                    runner.now,
                    this.options.environment,
                ),
            };
        }

        // request a stored integration's tokens with the secret its vault stores
        return { integration: row, server: await this.local(runner, row) };
    }

    /** Call the issuer of an integration an installation issues the tokens of. */
    async issuer(runner: Runner, reference: ObjectReference | null) {
        // require an installation issuing the integration's tokens
        const row = await ConnectionCredential.find(runner, reference);
        const issued = row.issuer;
        if (issued.kind !== "installation") {
            throw ConnectionError.of(
                "ISSUER_BLOCKED",
                `cannot get a token from integration '${row.clientId}': gets its tokens from '${issued.url}', not an installation`,
            );
        }

        // call the issuing installation's objects over its store through the egress, as any installation may
        const scope = issued.issuer.scope;
        const remote = this.options.connect(Egress.address(issued.name, scope), issued.package.id);
        const type = Issuer.type(issued.package);
        const target = { spaceId: scope, id: issued.issuer.id };
        const call = (method: string, input: JsonObject) =>
            ObjectRemote.run(
                remote,
                type,
                method,
                { ...target, ...input },
                scope,
                this.options.environment,
            );

        // read the issuer's answers as another package's, through the template's schemas
        return {
            issue: async (installation: string) =>
                Token.parse(await call("issue", { installation })),
            uninstall: async (installation: string) => {
                await call("uninstall", {
                    installation,
                });
            },
            installation: async (parameters: Readonly<Record<string, string>>) =>
                IssuedInstallation.parse(
                    await call("installation", {
                        parameters,
                    }),
                ).installation,
        };
    }

    /** Report whether this space has an integration, its own or a replica. */
    static async isStored(
        runner: Pick<Runner, "read">,
        reference: ObjectReference | null,
    ): Promise<boolean> {
        return (
            reference !== null &&
            (await runner.read(integration.table).findFirst({
                where: { id: integration.identifier(reference.id) },
            })) !== undefined
        );
    }

    /** Find a connection's integration, refusing a connection without one. */
    static async find(
        runner: Pick<Runner, "read">,
        reference: ObjectReference | null,
    ): Promise<Integration> {
        // require the integration
        if (reference === null) {
            throw ConnectionError.of("INTEGRATION_REQUIRED", "connection integration is required");
        }
        const row = await runner.read(integration.table).findFirst({
            where: {
                id: schema.identifier("integration").parse(reference.id),
            },
        });
        if (row === undefined || row.scope !== reference.scope) {
            throw ConnectionError.of(
                "INTEGRATION_NOT_FOUND",
                `integration '${reference.id}' of '${reference.scope}' not found`,
            );
        }

        return row;
    }

    /** Find the latest integration at an authorization server that a handle's account shares. */
    async resolve(
        runner: Runner,
        { handle, issuer }: { readonly handle: string; readonly issuer: string },
    ): Promise<ObjectReference | null> {
        // find the account, then list its integrations at its home
        const holder = await runner.query(runner.self, claim.call("holder", { handle }));
        if (holder === null) {
            return null;
        }
        const scope = Account.home(holder.account);
        const home = this.#home(scope);
        const listed = await Array.fromAsync(
            ListPage.all(async (input: { readonly cursor?: string }) => {
                const call = integration.call("list", { scope, ...input });

                return IntegrationPage.parse(await home.call(scope, call));
            }, {}),
        );

        // find the latest one of the server that the account registered itself
        const found = listed
            .map(readIntegration)
            .toSorted((one, other) => other.createdAt - one.createdAt)
            .find(
                (row) =>
                    row.registration === "static" &&
                    row.issuer.kind === "server" &&
                    row.issuer.url === issuer,
            );

        return found === undefined ? null : integration.reference(scope, found.id);
    }

    /**
     * Refuse an API that a person's account is not for.
     *
     * The integration of a publisher lists its APIs.
     * A key and a client registered for one connection are for the connection's own API.
     */
    async requireResource(
        runner: Runner,
        target: Pick<Connection, "integration" | "spec">,
        resource: string,
    ): Promise<void> {
        // read the APIs of the integration, which only its owner changes
        const { integration: client, spec } = target;
        const row =
            client === null ? undefined : (await this.integration(runner, client)).integration;
        const resources = row?.registration === "static" ? row.resources : [spec.resource];

        // refuse any other
        if (!resources.includes(resource)) {
            throw ConnectionError.of(
                "RESOURCE_DENIED",
                `resource '${resource}' is forbidden: not an API of the account's integration`,
            );
        }
    }

    /** Watch the account of a connection, returning the provider's receiver, null for none. */
    async watch(runner: Runner, row: Connection): Promise<string | null> {
        // require a provider that reports
        if (row.integration === null) {
            return null;
        }
        const { integration: found } = await this.integration(runner, row.integration);
        const { token } = await this.current(runner, row, runner.now);
        if (found.webhook === null || token === undefined) {
            return null;
        }

        // watch at the home of the integration, or here
        const { scope, id } = found;
        const input = {
            token: token.accessToken,
            connection: connection.reference(row.scope, row.id),
        };
        const home = await ConnectionCredential.#homeOf(runner, scope);
        if (home === this.options.consumer.scope) {
            await runner.mutate(this.#consumer(runner), [
                integration.call("watch", { scope, id, ...input }),
            ]);
        } else {
            const { environment } = this.options;
            const given = { ...input, scope, id };
            await ObjectRemote.run(
                this.#home(home),
                integration,
                "watch",
                given,
                scope,
                environment,
            );
        }

        return found.webhook.target;
    }

    /** Report a change to the connection of a watch, returning whether a borrower needs it. */
    async report(
        runner: Runner,
        { installation, connection: { scope, id } }: Pick<Watch, "installation" | "connection">,
    ): Promise<boolean> {
        // report at the home of the connection, or here
        const input = { scope, connection: connection.identifier(id) };
        const call = connection.call("report", input);
        const answer =
            installation.scope === this.options.consumer.scope
                ? (await runner.mutate(this.#consumer(runner), [call]))[0]
                : await ObjectRemote.run(
                      this.#home(installation.scope),
                      connection,
                      "report",
                      input,
                      scope,
                      this.options.environment,
                  );

        return REPORTED.parse(answer).isWatched;
    }

    /** Send a report without content to a public address, returning the status. */
    async send(url: URL, token: string, id: string): Promise<number> {
        const { clock, network } = this.options.environment;
        const request = new Request(url.href, {
            method: "POST",
            headers: { [REPORT_TOKEN]: token, [REPORT_ID]: id },
            redirect: "manual",
            signal: clock.timeout(SEND_TIMEOUT),
        });
        try {
            const response = await network.fetch(request, { isPublicOnly: true });
            await response.body?.cancel();

            return response.status;
        } catch (cause) {
            throw ConnectionError.of("SERVER_UNREACHABLE", `could not reach '${url.origin}'`, {
                cause,
            });
        }
    }

    /** Refuse a report of any installation but the home of the connection's integration. */
    async requireReporter(
        runner: Runner,
        caller: AccessContext,
        id: Identifier<"connection">,
        scope: string,
    ): Promise<void> {
        // find the integration, in the connection's own scope
        const row = await runner.read(connection.table).findFirst({ where: { id, scope } });
        const from = row?.integration?.scope;
        const home =
            from === undefined ? undefined : await ConnectionCredential.#homeOf(runner, from);

        // compare the caller with the connections of its home
        const reporter =
            home === undefined
                ? undefined
                : principal.installation.reference(
                      home,
                      await InstallationId.of(
                          { id: home },
                          CONNECTION_INSTALLATION,
                          this.options.environment.crypto,
                      ),
                  );
        if (reporter === undefined || !Subject.same(Caller.sender(caller), reporter)) {
            throw ConnectionError.of("CONNECTION_NOT_FOUND", `connection '${id}' not found`);
        }
    }

    /** Find the home of a scope, which is a space or an account. */
    static async #homeOf(runner: Runner, scope: string): Promise<string> {
        return space.identifies(scope) ? scope : await Account.homeOf(runner, scope);
    }

    /** Address a stored integration's server as its client, with its vault's secret. */
    async local(runner: Runner, row: Integration): Promise<AuthorizationServer> {
        return this.server(row, await this.#secret(runner, row), runner.now);
    }

    /** Register a client in a scope at a resource's authorization server. */
    async register(
        scope: string,
        request: {
            readonly resource: string;
            readonly redirectUri: string;
        },
        runner: Runner,
    ): Promise<Registration & Pick<Integration, "scope" | "id">> {
        // register at the home of the scope's account, or here as the system of the scope
        const home = await Account.homeOf(runner, scope);
        const isHere = home === this.options.consumer.scope;
        const { environment } = this.options;
        const registered = isHere
            ? await runner
                  .mutate(runner.self, [
                      integration.call("register", { ...integration.in(scope), ...request }),
                  ])
                  .then(([created]) => created)
            : await ObjectRemote.run(
                  this.#home(home),
                  integration,
                  "register",
                  { scope, ...request },
                  scope,
                  environment,
              );
        const { id } = REGISTERED.parse(registered);

        // read the client there, as the row of a creation shows only what its caller may read
        const target = { scope, id };
        const registration = isHere
            ? await runner.query(runner.self, integration.call("registration", target))
            : await ObjectRemote.run(
                  this.#home(home),
                  integration,
                  "registration",
                  target,
                  scope,
                  environment,
              );

        return { ...Registration.parse(registration), ...target };
    }

    /** Store a connection's credential in the vault. */
    async write(
        runner: Runner,
        row: { readonly id: string },
        credential: Credential,
    ): Promise<void> {
        await this.put(runner, row.id, Credential.write(credential));
    }

    /**
     * Split a token from its account, refusing another account or one connected already.
     *
     * A connection's account never changes, as its loans are for that account.
     * An account has one connection per integration, as revoking one token may revoke them all.
     */
    async identify(
        runner: Runner,
        row: Connection,
        issued: Token,
        signIn?: Pick<AuthorizationRequest, "user" | "scopes">,
    ): Promise<{
        /** The token. */
        readonly token: Token;
        /** The account, with its provider's title alone for a token without one. */
        readonly account: Partial<TokenIdentity>;
        /** The connection of the account. */
        readonly id: Connection["id"];
    }> {
        // title a token without an account by its provider once
        const { identity, ...token } = issued;
        if (identity === undefined && row.title !== null) {
            return { token, account: {}, id: row.id };
        } else if (identity === undefined) {
            const { integration: provider } = await this.integration(runner, row.integration);

            return { token, account: { title: provider.title }, id: row.id };
        }

        // refuse another account than the first one
        const { subject } = identity;
        if (row.subject !== null && row.subject !== subject) {
            throw ConnectionError.of(
                "ACCOUNT_INVALID",
                `account is invalid: connection '${row.id}' has another one`,
            );
        }

        // return a new token for the same account
        if (row.storedAt !== null) {
            return { token, account: identity, id: row.id };
        }

        // find another connection of the account
        const same = await runner
            .read(connection.table)
            .findMany({ where: { scope: row.scope, subject, id: { ne: row.id } } });
        const used = canonicalize(row.integration);
        const other = same.find(
            (each) => canonicalize(each.integration) === used && each.storedAt !== null,
        );
        if (other === undefined) {
            return { token, account: identity, id: row.id };
        }

        // renew it only for its owner, with all its scopes, unless a package declared one
        const scopes = token.scopes ?? signIn?.scopes ?? [];
        const isRenewable =
            signIn !== undefined &&
            Subject.same(other.owner, signIn.user) &&
            other.granted.every((scope) => scopes.includes(scope)) &&
            Connection.isAccount(row) &&
            Connection.isAccount(other) &&
            other.deletedAt === null;
        if (!isRenewable) {
            throw ConnectionError.of(
                "ACCOUNT_EXISTS",
                `account already exists: connection '${other.id}' has it`,
                { data: { connection: other.id } },
            );
        }

        return { token, account: identity, id: other.id };
    }

    /** Record a connection's authorization and fields, refusing a deleted connection. */
    async observe(
        runner: Runner,
        row: Pick<Connection, "id">,
        decision: Decision,
        fields: Readonly<Record<string, JsonValue>>,
    ): Promise<void> {
        // read the connection at its current revision
        const current = await runner.read(connection.table).findFirst({ where: { id: row.id } });
        if (current === undefined) {
            throw ConnectionError.of("CONNECTION_NOT_FOUND", `connection '${row.id}' not found`);
        }

        // decide under the refresh condition
        await runner.mutate(runner.self, [
            Report.call(connection, current, { decision, fields }, AUTHORIZED_CONDITION),
        ]);
    }

    /** Address an integration's server as its client, with its secret or public, at a time. */
    server(
        row: Pick<Integration, "issuer" | "endpoints" | "clientId" | "authentication">,
        clientSecret: string | undefined,
        now: number,
    ): AuthorizationServer {
        return new AuthorizationServer({
            issuer: IntegrationIssuer.url(row.issuer),
            endpoints: row.endpoints,
            client: {
                clientId: row.clientId,
                authentication: row.authentication,
                ...(clientSecret === undefined ? {} : { secret: clientSecret }),
            },
            fetch: this.options.fetch,
            now,
            environment: this.options.environment,
        });
    }

    /** Decide whether this space stores the integrations of a scope's account, as its primary. */
    isPrimary(chain: readonly string[]): boolean {
        const [scope, enclosing] = chain;
        const accountId = scope !== undefined && account.identifies(scope) ? scope : enclosing;

        return accountId !== undefined && Account.home(accountId) === this.options.consumer.scope;
    }

    /** Connect to the connections of another home, whose store any installation may reach. */
    #home(home: string): ObjectRemote {
        return this.options.connect(
            Egress.address(CONNECTION_INSTALLATION, home),
            connectionPackage.id,
        );
    }

    /** Read a stored integration's secret, absent for a client authenticating with none. */
    async #secret(runner: Runner, row: Integration): Promise<string | undefined> {
        return row.authentication === "none" ? undefined : this.readSecret(runner, row.id);
    }

    /** Report whether a failure ends a person's grant, refused or without a refresh token. */
    static isGrantExpired(error: unknown): boolean {
        return (
            OAuthRefusal.code(error) === "invalid_grant" ||
            ConnectionError.is(error, "REFRESH_TOKEN_BLOCKED")
        );
    }

    /** Obtain and store a new token, marking the connection authorized or its grant expired. */
    async refresh(runner: Runner, row: Connection, now: number): Promise<Credential> {
        // obtain the token from the stored credential, or from none before the first is stored
        const credential = row.storedAt === null ? {} : await this.read(runner, row);
        let token: Token;
        try {
            const obtained = await this.#obtain(runner, row, credential, now);
            ({ token } = await this.identify(runner, row, obtained));
        } catch (error) {
            if (ConnectionCredential.isGrantExpired(error)) {
                const message = "the authorization server refused the grant; authorize again";
                await this.observe(
                    runner,
                    row,
                    { status: "unknown", reason: EXPIRED, message },
                    { expiresAt: null },
                );
            }
            throw error;
        }

        // store the token and the refresh token a server did not rotate
        const refreshToken = token.refreshToken ?? credential.token?.refreshToken;
        const next: Credential = {
            ...credential,
            token: { ...token, ...(refreshToken === undefined ? {} : { refreshToken }) },
        };
        await this.write(runner, row, next);

        // mark the connection authorized until the token expires
        await this.observe(runner, row, AUTHORIZED, {
            expiresAt: token.expiresAt ?? null,
            granted: token.scopes ?? (row.granted.length > 0 ? row.granted : row.spec.scopes),
            storedAt: now,
            failures: 0,
        });

        return next;
    }

    /** Obtain a new token the way a connection's kind does. */
    async #obtain(
        runner: Runner,
        row: Connection,
        credential: Credential,
        now: number,
    ): Promise<Token> {
        // issue an installation's token through the integration's issuer
        const protocol = row.spec.protocol;
        if (protocol.kind === "installation") {
            const issued = await this.issuer(runner, row.integration);

            return issued.issue(requireSubject(row));
        }
        // request a token at the token endpoint for a grant the connection has itself
        const client = await this.integration(runner, row.integration);
        if (protocol.kind === "client-credentials" || protocol.kind === "jwt") {
            return this.#grant(client.server, row, credential, now);
        }
        // exchange the source connection's token (RFC 8693)
        else if (protocol.kind === "token-exchange") {
            const source = await this.#source(runner, protocol.source, now);

            return client.server.token({
                grant_type: TOKEN_EXCHANGE,
                subject_token: source,
                subject_token_type: ACCESS_TOKEN_TYPE,
                ...scopeParameter(row),
                resource: row.spec.resource,
            });
        }

        return refreshGrant(client.server, row, credential);
    }

    /** Request a client credentials (RFC 6749 4.4) or JWT bearer (RFC 7523 2.1) token now. */
    async #grant(
        server: AuthorizationClient,
        row: Connection,
        credential: Credential,
        now: number,
    ): Promise<Token> {
        // request a client credentials token for the resource
        const protocol = row.spec.protocol;
        if (protocol.kind !== "jwt") {
            const resource = { resource: row.spec.resource };

            return server.token({
                grant_type: "client_credentials",
                ...scopeParameter(row),
                ...resource,
            });
        }

        // sign an assertion with the connection's key and present it
        const material = credential.material;
        if (material?.kind !== "jwt") {
            throw ConnectionError.of(
                "CREDENTIAL_BLOCKED",
                "cannot sign an assertion for the connection: missing signing key",
            );
        }
        const assertion = await Assertion.sign(
            {
                issuer: protocol.issuer,
                subject: protocol.subject,
                audience: server.endpoints.token ?? server.issuer,
                key: material.privateKey,
                ...scopeParameter(row),
            },
            now,
            this.options.environment,
        );

        return server.token({ grant_type: JWT_BEARER, assertion, ...scopeParameter(row) });
    }

    /** Read the current access token of a token exchange's source connection. */
    async #source(runner: Runner, reference: ObjectReference, now: number): Promise<string> {
        // read the source connection's current token
        const row = present(
            await runner.read(connection.table).findFirst({
                where: {
                    id: schema.identifier("connection").parse(reference.id),
                },
            }),
            `the source connection ${reference.id}`,
        );
        const token = (await this.current(runner, row, now)).token;
        if (token === undefined) {
            throw ConnectionError.of(
                "CREDENTIAL_BLOCKED",
                `cannot use connection '${reference.id}': missing access token`,
            );
        }

        return token.accessToken;
    }
}

/** Refresh a person's grant with its refresh token (RFC 6749 6). */
function refreshGrant(
    server: AuthorizationClient,
    row: Connection,
    credential: Credential,
): Promise<Token> {
    // require the refresh token, asking a person to authorize again without one
    const refreshToken = credential.token?.refreshToken;
    if (refreshToken === undefined) {
        throw ConnectionError.of(
            "REFRESH_TOKEN_BLOCKED",
            "cannot refresh the connection: missing refresh token, so authorize again",
        );
    }

    return server.token({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        ...(row.granted.length === 0 ? scopeParameter(row) : { scope: row.granted.join(" ") }),
    });
}

/** Write a connection's requested scopes as a scope parameter, absent without any. */
function scopeParameter(row: Connection): { readonly scope?: string } {
    return row.spec.scopes.length === 0 ? {} : { scope: row.spec.scopes.join(" ") };
}

/** Require the installation a connection authorized. */
function requireSubject(row: Connection): string {
    if (row.subject === null) {
        throw ConnectionError.of(
            "CONNECTION_BLOCKED",
            `cannot use connection '${row.id}': not installed yet`,
        );
    }

    return row.subject;
}
