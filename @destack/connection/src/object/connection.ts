import { Expression, type SelectRecord } from "@destack/db";
import { ConnectionError } from "../error/error.ts";
import { permission, relation, through, union } from "@destack/access";
import {
    type MethodCallOf,
    CONSUMER,
    defineObject,
    field,
    type RowShape,
    Shape,
} from "@destack/object";
import { RedirectUri } from "../oauth/server.ts";
import { integration } from "./integration.ts";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { Credential, Material } from "../credential/credential.ts";
import { ConnectionKind, ConnectionSpec } from "../declare/connection.ts";
import { ConnectionProtocol } from "../declare/protocol.ts";
import { AccountHandle, UniverseOrigin } from "@destack/account/address";
import { account, space } from "@destack/account/object";
import {
    bindable,
    type Condition,
    type Decision,
    propagated,
    provisioned,
    SYNCED,
} from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** The token type of an access token exchanged for another (RFC 8693 3). */
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** A connection leased to a call: its protocol, current credential and the API they are for. */
export const ConnectionLease = schema.object({
    /** How requests carry the credential. */
    protocol: ConnectionProtocol,
    /** The current credential. */
    credential: Credential,
    /** The API the credential is for, below which its calls go. */
    resource: schema.url({ protocol: /^https$/u }),
});
/** A connection leased to a call. */
export type ConnectionLease = schema.Infer<typeof ConnectionLease>;

/** A started authorization: the page the person approves it on, and the request's state. */
export const AuthorizationStart = schema.discriminatedUnion("kind", [
    schema.object({
        /** An authorization page with code grant and PKCE (RFC 6749 4.1, RFC 7636). */
        kind: schema.literal("page"),
        /** The page the person approves the authorization on. */
        url: schema.httpUrl(),
        /** The state the authorization server returns. */
        state: schema.string().min(1),
        /** The redirect URI the authorization server returns to. */
        redirectUri: RedirectUri,
        /** The PKCE code verifier. */
        verifier: schema.string().min(1),
        /** The client of a dynamic registration, then used by the connection, if any. */
        registered: ObjectReference.nullable(),
    }),
    schema.object({
        /** An integration's installation page. */
        kind: schema.literal("installation"),
        /** The page the person installs the integration on. */
        url: schema.httpUrl(),
        /** The state the installation page returns. */
        state: schema.string().min(1),
        /** The redirect URI the installation page returns to. */
        redirectUri: RedirectUri,
    }),
    schema.object({
        /** The device authorization grant (RFC 8628). */
        kind: schema.literal("device"),
        /** The verification page the person enters the user code on. */
        url: schema.httpUrl(),
        /** The device code the controller polls with. */
        deviceCode: schema.string().min(1),
        /** The code the person enters. */
        userCode: schema.string().min(1),
        /** The seconds between polls. */
        interval: schema.number().int().positive(),
    }),
]);
/** A started authorization. */
export type AuthorizationStart = schema.Infer<typeof AuthorizationStart>;

/** The page of a started authorization. */
export const AuthorizationPage = schema.object({
    /** The page the person approves the authorization on. */
    url: schema.httpUrl(),
    /** The code the person enters on the page, for the device authorization grant. */
    userCode: schema.string().min(1).exactOptional(),
});
/** The page of a started authorization. */
export type AuthorizationPage = schema.Infer<typeof AuthorizationPage>;

/** The integration of a publisher at an authorization server. */
export const ConnectionProvider = schema.object({
    /** The handle of the publisher, such as a bridge's. */
    handle: AccountHandle,
    /** The issuer identifier of the authorization server. */
    issuer: schema.url({ protocol: /^https$/u }),
});
/** The integration of a publisher at an authorization server. */
export type ConnectionProvider = schema.Infer<typeof ConnectionProvider>;

/** The account to connect. */
export const ConnectionInput = schema.object({
    /** The API and the way to authenticate. */
    spec: ConnectionSpec,
    /** The name of a key's account, such as Stripe. */
    title: schema
        .string()
        .min(1)
        .meta({ label: t.context("label")`name` })
        .exactOptional(),
    /** The integration to sign in through, absent for a key or a registered client. */
    provider: ConnectionProvider.exactOptional(),
    /** The URI the authorization server redirects the person back to. */
    redirectUri: RedirectUri.exactOptional(),
    /** The key or certificate, absent for an authorization. */
    material: schema
        .sensitive(Material)
        .meta({ label: t.context("label")`key` })
        .exactOptional(),
});
/** The account to connect. */
export type ConnectionInput = schema.Infer<typeof ConnectionInput>;

/** A started connection. */
export const ConnectionStart = schema.object({
    /** The connection. */
    id: schema.identifier("connection"),
    /** Whether the connection exists already, waiting for a sign-in. */
    isWaiting: schema.boolean(),
    /** The integration, null for none. */
    integration: ObjectReference.nullable(),
    /** The started authorization, null for a stored key. */
    authorization: AuthorizationStart.nullable(),
});
/** A started connection. */
export type ConnectionStart = schema.Infer<typeof ConnectionStart>;

/** What a completed authorization granted, its credential already in the vault. */
export const AuthorizationGrant = schema.object({
    /** The request the completion used. */
    request: schema.identifier("authorization-request"),
    /** The connection that has the account. */
    connection: schema.identifier("connection"),
    /** The external account's identifier, where the server gives it. */
    subject: schema.string().min(1).exactOptional(),
    /** The external account as people know it, where the server gives it. */
    title: schema.string().min(1).exactOptional(),
    /** The scopes granted. */
    scopes: schema.array(schema.string().min(1)),
    /** The access token's expiry, absent for a token that does not expire. */
    expiresAt: schema.number().int().exactOptional(),
});
/** What a completed authorization granted. */
export type AuthorizationGrant = schema.Infer<typeof AuthorizationGrant>;

/** The refresh decision of an authorized connection. */
export const AUTHORIZED: Decision = { status: "true", reason: SYNCED, message: "" };

/** The refresh decision of a connection that waits for a person. */
export const PENDING: Decision = {
    status: "unknown",
    reason: "Pending",
    message: "waiting for a person to authorize the connection",
};

/** Whether a connection's authorization has a valid token. */
export const AUTHORIZED_CONDITION = "authorized";

/** The reason of a connection whose grant the authorization server refused. */
export const EXPIRED = "Expired";

/** The definition of a connection without a declaring app. */
export const ACCOUNT_DEFINITION = "account";

/** The controller refreshing a connection's token. */
export const REFRESH_CONTROLLER = "refresh";

/** One external account's credential, the resource of the connection kind, leased to calls. */
export const connection = defineObject(
    {
        name: "connection",
        plural: "connections",
        title: t`${plural(argument("count"), { one: "connection", other: "connections" })}`,
        icon: "globe",
        scope: [space, account],
        fields: {
            /** The integration whose client receives tokens, for OAuth kinds and installations. */
            integration: field.json(ObjectReference).optional(),
            /** The scopes the authorization granted, which may differ from the requested ones. */
            granted: field.json(schema.array(schema.string().min(1))).default([]),

            /** The external account's identifier, such as a user or installation identifier. */
            subject: field.string(schema.string().min(1)).optional(),
            /** The external account as people know it, such as ada@example.com. */
            title: field.string(schema.string().min(1)).optional(),
            /** The current access token's expiry, absent for credentials that do not expire. */
            expiresAt: field.time().optional(),
            /** When the authorization server refused the grant, absent for a sign-in that works. */
            expiredAt: field.time().optional().hidden(),
            /** When the vault last stored the credential, absent while it stores none. */
            storedAt: field.time().optional(),
            /** The refreshes that failed in a row since the last one that succeeded. */
            failures: field.integer().default(0),
            /** When the controller next refreshes, retries or polls, absent while none is due. */
            renewAt: field.time().optional(),
        },
        convert: {
            2: {
                spec: Expression.object({
                    resource: Expression.path(Expression.column("spec"), "resource"),
                    scopes: Expression.path(Expression.column("spec"), "scopes"),
                    protocol: Expression.column("protocol"),
                }),
                deletedAt: Expression.case(
                    Expression.scalar(
                        Expression.path(
                            Expression.column("conditions"),
                            AUTHORIZED_CONDITION,
                            "reason",
                        ),
                        "text",
                    ),
                    [{ when: "Disconnected", then: Expression.column("updatedAt") }],
                    Expression.column("deletedAt"),
                ),
            },
            3: {
                expiredAt: Expression.case(
                    Expression.scalar(
                        Expression.path(
                            Expression.column("conditions"),
                            AUTHORIZED_CONDITION,
                            "reason",
                        ),
                        "text",
                    ),
                    [
                        {
                            when: EXPIRED,
                            then: Expression.scalar(
                                Expression.path(
                                    Expression.column("conditions"),
                                    AUTHORIZED_CONDITION,
                                    "changedAt",
                                ),
                                "integer",
                            ),
                        },
                    ],
                    Expression.literal(null),
                ),
            },
        },
        access: {
            permissions: {
                read: union(relation(CONSUMER), through("scope", "serve")),
                manage: through("scope", "manage"),
                declare: union(permission("manage"), through("scope", "provision")),
                use: union(relation(CONSUMER), permission("manage")),
                /** Connect a new account in the scope. */
                connect: union(through("scope", "manage"), through("scope", "provision")),
                control: through("scope", "provision"),
            },
            reserved: ["use"],
        },
        traits: [
            provisioned({
                kind: ConnectionKind,
                conditions: {
                    [AUTHORIZED_CONDITION]: {
                        controller: REFRESH_CONTROLLER,
                        title: t.context("label")`Sign-in`,
                        reasons: {
                            Pending: t`Waiting for the sign-in.`,
                            [EXPIRED]: t`The sign-in ended. Sign in again.`,
                            Denied: t`The sign-in was refused.`,
                        },
                        times: { [EXPIRED]: "expiredAt" },
                    },
                },
                stalls: ["Pending", EXPIRED],
            }),
            bindable({ by: "manage" }),
            propagated({}),
        ],
    },
    (method) => ({
        /** Declare a connection of a spec, its credential then rotated in or authorized. */
        create: method.create({
            permission: "declare",
            fields: [
                "name",
                "definitionPackageId",
                "definitionVersion",
                "definitionName",
                "spec",
                "placement",
                "retention",
                "integration",
            ],
        }),
        /** Replace a supplied credential's material, storing it in the vault first. */
        rotate: method.mutation({
            title: t.context("action")`Rotate`,
            success: t`${argument("objects")} rotated`,
            failure: t`Could not rotate ${argument("objects")}`,
            icon: "refresh-cw",
            permission: "manage",
            input: schema.object({
                /** The material the connection's kind sends, such as a new API key. */
                material: schema.sensitive(Material).meta({ label: t.context("label")`key` }),
            }),
            isPredicted: false,
        }),
        /** Lease the connection's protocol and current credential to a call its egress sends. */
        lease: method.query({
            title: t.context("action")`Lease`,
            isHidden: true,
            permission: "use",
            output: schema.sensitive(ConnectionLease),
            prepared: schema.sensitive(ConnectionLease),
            isAudited: true,
        }),
        /** Connect an account with a key, or start its authorization. */
        connect: method.mutation({
            title: t.context("action")`Connect`,
            success: t`${argument("objects")} connected`,
            failure: t`Could not connect ${argument("objects")}`,
            icon: "plug",
            permission: "connect",
            target: "scope",
            input: ConnectionInput,
            output: schema.object({
                /** The connection. */
                id: schema.identifier("connection"),
                ...AuthorizationPage.partial().shape,
            }),
            prepared: ConnectionStart,
            isPredicted: false,
        }),
        /** Authorize the account again, or for more scopes. */
        authorize: method.mutation({
            title: t.context("action")`Sign in again`,
            success: t`Sign-in to ${argument("objects")} started`,
            failure: t`Could not start the sign-in to ${argument("objects")}`,
            icon: "log-in",
            permission: "manage",
            input: schema.object({
                /** The URI the authorization server redirects the person back to. */
                redirectUri: RedirectUri.exactOptional(),
                /** Further scopes, beside the granted ones. */
                scopes: schema.array(schema.string().min(1)).default([]),
            }),
            output: AuthorizationPage,
            prepared: AuthorizationStart,
        }),
        /** Complete the authorization with the authorization server's redirect parameters. */
        complete: method.mutation({
            permission: "manage",
            input: schema.object({
                /** The redirect's query parameters, its state and code among them. */
                parameters: schema.record(schema.string(), schema.string()),
            }),
            prepared: AuthorizationGrant,
        }),
        /** Report a change of the account to its borrowers, as the home of the integration. */
        report: method.mutation({
            permission: "read",
            target: "scope",
            authorization: "server",
            input: schema.object({
                /** The connection. */
                connection: schema.identifier("connection"),
            }),
            output: schema.object({
                /** Whether a borrower takes reports. */
                isWatched: schema.boolean(),
            }),
            isPredicted: false,
        }),
        /** Delete the connection with its loans, and revoke the credential. */
        delete: method.delete({
            title: t.context("action")`Disconnect`,
            permission: "manage",
            question: t`Disconnect ${argument("objects")}?`,
            description: t`Apps keep what they already loaded, but can no longer use the account.`,
            success: t`${argument("objects")} disconnected`,
        }),
    }),
);
/** A persisted connection. */
export type Connection = SelectRecord<typeof connection.table>;

/** Connections: the checks their creation runs, and the installation an authorized one holds. */
export const Connection = {
    /** Follow each integration of another scope a live connection refers to, from its home. */
    shape(): RowShape {
        return Shape.per(connection, {
            parameters: async () => undefined,
            where: () => ({ deletedAt: { isNull: true } }),
            shape: async (row) =>
                row.integration === null || row.integration.scope === row.scope
                    ? undefined
                    : {
                          scope: row.integration.scope,
                          queries: [
                              integration.query({
                                  where: { id: integration.identifier(row.integration.id) },
                              }),
                          ],
                      },
        });
    },

    /** Read a connection's refresh condition, absent before the first refresh. */
    authorization(row: Pick<Connection, "conditions">): Condition | undefined {
        return row.conditions[AUTHORIZED_CONDITION];
    },

    /** Write the page that providers return a person to, at the plain host for a local universe. */
    redirectUri(universe: string): string {
        const page = new URL(UniverseOrigin.page("connect"), universe);
        if (page.hostname.endsWith(".localhost")) {
            page.hostname = "localhost";
        }

        return page.href;
    },

    /** Report whether a person connected it, instead of a package declaring it. */
    isAccount(row: Pick<Connection, "definitionPackageId" | "definitionName">): boolean {
        return (
            row.definitionPackageId === connection.package.id &&
            row.definitionName === ACCOUNT_DEFINITION
        );
    },

    /** Report whether a connection leases: authorized, or failing to refresh a live token. */
    isLeasable(
        row: Pick<Connection, "conditions" | "storedAt" | "expiresAt">,
        now: number,
    ): boolean {
        const authorization = Connection.authorization(row);
        const isLive = row.storedAt !== null && row.expiresAt !== null && row.expiresAt > now;

        return authorization?.status === "true" || (authorization?.reason === "Failing" && isLive);
    },

    /** Read the installation an authorized connection holds of an integration, null otherwise. */
    installation(
        row: Pick<Connection, "spec" | "conditions" | "subject">,
        integrated: { readonly clientId: string } | undefined,
        clientId: string,
    ): string | null {
        const isAuthorized =
            row.spec.protocol.kind === "installation" &&
            Connection.authorization(row)?.status === "true" &&
            integrated?.clientId === clientId;

        return isAuthorized ? row.subject : null;
    },

    /** Require a token exchange's source to be a same-scope connection the caller manages. */
    async requireSource(
        context: MethodCallOf<typeof connection, "create", unknown>,
    ): Promise<void> {
        // check only a token exchange
        const { protocol } = context.input.spec;
        if (protocol.kind !== "token-exchange") {
            return;
        }

        // refuse a source outside the connection's scope, then one the caller does not manage
        const { source } = protocol;
        if (!connection.is(source) || source.scope !== context.scope) {
            throw ConnectionError.of(
                "EXCHANGE_SOURCE_DENIED",
                `token exchange source is forbidden: must be a connection of '${context.scope}'`,
            );
        }
        await context.require(connection.permission("manage"), source);
    },
};
