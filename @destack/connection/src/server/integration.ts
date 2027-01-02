import { anyone, InstallationId, principal, type Creation } from "@destack/access";
import type { MethodCallOf, ObjectServer, ResultOf } from "@destack/object";
import { present } from "@destack/schema";
import { ConnectionError } from "../error/error.ts";
import { type Integration, integration, type Registration } from "../object/integration.ts";
import { AuthorizationGrant } from "../oauth/grant.ts";
import { AuthorizationServer } from "../oauth/server.ts";
import { Runner, ConnectionCredential } from "./token.ts";
import { findAccount, requireWatcher, watchAccount } from "./watch.ts";

/** Serve integrations. */
export function integrationServer(tokens: ConnectionCredential): ObjectServer<typeof integration> {
    return {
        methods: {
            create: {
                // relate anyone to a public integration, and the installation issuing its tokens
                relate: (context) => relate(context),
                authorize: async (context) => requireSecret(context),
                handle: (context, next) => create(context, next, tokens),
            },
            register: {
                prepare: (context) =>
                    register(
                        present(context.id, "a registered client's identifier"),
                        context.input,
                        tokens,
                        context,
                    ),
                handle: (context, next) =>
                    next(
                        context.with({
                            input: {
                                ...context.input,
                                ...context.prepared,
                                registration: "dynamic",
                            },
                        }),
                    ),
            },
            registration: { handle: async (context) => registrationOf(context.target) },
            resolve: {
                prepare: (context) => tokens.resolve(context, context.input),
                handle: async (context) => context.prepared,
            },
            authorizeDevice: {
                prepare: async (context) => {
                    const { scopes, resource } = context.input.request;

                    return (await client(context, tokens)).authorizeDevice(scopes, resource);
                },
                handle: async (context) => context.prepared,
            },
            requestToken: {
                prepare: async (context) =>
                    (await client(context, tokens)).token(
                        AuthorizationGrant.form(context.input.grant),
                    ),
                handle: async (context) => context.prepared,
            },
            revokeToken: {
                prepare: async (context) => {
                    const { token, hint } = context.input.revocation;
                    await (await client(context, tokens)).revoke(token, hint);

                    return {};
                },
                handle: async (context) => context.prepared,
            },
            watch: {
                authorize: async (context) => requireWatcher(context),
                prepare: (context) => findAccount(context, tokens),
                handle: (context) => watchAccount(context, tokens),
            },
            delete: (call, next) => destroy(call, next, tokens),
        },
    };
}

/** Relate anyone to a public integration, and the installation issuing its tokens. */
async function relate(
    context: MethodCallOf<typeof integration, "create", unknown>,
): Promise<Creation> {
    // relate anyone to a public one
    const { input } = context;
    const everyone =
        input.isPublic === true
            ? [{ relation: "public", subject: anyone.reference("*", "*") }]
            : [];

    // relate the installation an installation issuer declares in its space
    const { issuer } = input;
    const issuing =
        issuer.kind === "installation"
            ? [
                  {
                      relation: "issuer",
                      subject: principal.installation.reference(
                          issuer.issuer.scope,
                          await InstallationId.of(
                              { id: issuer.issuer.scope },
                              issuer.name,
                              context.environment.crypto,
                          ),
                      ),
                  },
              ]
            : [];

    return { relationships: [...everyone, ...issuing] };
}

/** Require a secret exactly when the client authenticates with one, none for an installed app. */
function requireSecret(context: MethodCallOf<typeof integration, "create", unknown>): void {
    // refuse a secret for an installed app
    const { issuer, authentication, secret } = context.input;
    if (issuer.kind === "installation" && secret !== undefined) {
        throw ConnectionError.of(
            "SECRET_INVALID",
            "client secret is invalid: unsupported for installed apps' integrations",
        );
    }
    // require a secret exactly when the client authenticates with one
    else if ((authentication === "none") !== (secret === undefined)) {
        const needed = authentication === "none" ? "no secret" : "a secret";
        throw ConnectionError.of(
            "SECRET_INVALID",
            `client secret is invalid: an integration authenticating with '${authentication}' needs '${needed}'`,
        );
    }
}

/** Create an integration with the secret of a confidential client. */
async function create(
    context: MethodCallOf<typeof integration, "create">,
    next: () => Promise<ResultOf<typeof integration, "create">>,
    tokens: ConnectionCredential,
): Promise<ResultOf<typeof integration, "create">> {
    // create the integration, then its secret
    const created = await next();
    const { secret } = context.input;
    if (secret !== undefined) {
        await tokens.put(context, created.id, secret);
    }

    return created;
}

/** Register a client at a resource's authorization server, storing an issued secret. */
async function register(
    id: string,
    request: { readonly resource: string; readonly redirectUri: string },
    tokens: ConnectionCredential,
    runner: Runner,
): Promise<Registration> {
    // find the resource's authorization server and its registration endpoint
    const { fetch } = tokens.options;
    const { issuer, endpoints } = await AuthorizationServer.discover(request.resource, fetch);
    if (endpoints.registration === undefined) {
        throw ConnectionError.of(
            "REGISTRATION_UNSUPPORTED",
            `dynamic client registration at '${issuer}' is not supported`,
        );
    }

    // register a client
    const issued = await AuthorizationServer.register(
        endpoints.registration,
        [request.redirectUri],
        fetch,
    );
    const registration = {
        title: new URL(issuer).host,
        issuer: { kind: "server" as const, url: issuer },
        endpoints,
        clientId: issued.clientId,
        authentication: issued.authentication,
        redirectUris: [request.redirectUri],
    };
    if (issued.secret === undefined) {
        return registration;
    }

    // store the issued secret
    await tokens.put(runner, id, issued.secret);

    return registration;
}

/** Delete an integration, destroying a confidential client's secret with it. */
async function destroy(
    context: MethodCallOf<typeof integration, "delete">,
    next: () => Promise<ResultOf<typeof integration, "delete">>,
    tokens: ConnectionCredential,
): Promise<ResultOf<typeof integration, "delete">> {
    // delete the integration, then its secret
    const target = context.target;
    const deleted = await next();
    if (target.authentication !== "none") {
        await tokens.remove(context, target.id);
    }

    return deleted;
}

/** Take the client of an integration, without the fields of its row. */
function registrationOf(row: Integration): Registration {
    const { title, issuer, endpoints, clientId, authentication, redirectUris } = row;

    return { title, issuer, endpoints, clientId, authentication, redirectUris };
}

/** Call the target integration's server as its client, with its secret. */
async function client(
    context: MethodCallOf<
        typeof integration,
        "requestToken" | "revokeToken" | "authorizeDevice",
        unknown
    >,
    tokens: ConnectionCredential,
): Promise<AuthorizationServer> {
    const target = context.target;

    return tokens.local(context, target);
}
