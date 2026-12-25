import { type SelectRecord } from "@destack/db";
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
import { ConnectionKind } from "../declare/connection.ts";
import { AccountHandle } from "@destack/account/address";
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

/** How a connection authenticates at its external system, with what each kind needs. */
export const ConnectionProtocol = schema.discriminatedUnion("kind", [
    schema.object({
        /** An API key sent in a header. */
        kind: schema.literal("key"),
        /** The header sending the key, such as authorization or x-api-key. */
        header: schema.string().min(1),
        /** The scheme before the key, such as Bearer, absent to send the key alone. */
        scheme: schema.string().min(1).exactOptional(),
    }),
    schema.object({
        /** HTTP message signatures (RFC 9421). */
        kind: schema.literal("signature"),
        /** The signature algorithm (RFC 9421 6.2.2). */
        algorithm: schema.enum(["hmac-sha256", "ed25519"]),
        /** The key identifier the verifier looks the key up by. */
        keyId: schema.string().min(1),
    }),
    schema.object({
        /** AWS Signature Version 4. */
        kind: schema.literal("sigv4"),
        /** The AWS region, such as eu-central-1. */
        region: schema.string().min(1),
        /** The service's signing name, such as s3 or execute-api. */
        service: schema.string().min(1),
    }),
    schema.object({
        /** A JWT assertion exchanged for an access token (RFC 7523 2.1). */
        kind: schema.literal("jwt"),
        /** The assertion's issuer, such as a service account's address. */
        issuer: schema.string().min(1),
        /** The assertion's subject, the issuer itself for a service account. */
        subject: schema.string().min(1),
    }),
    schema.object({
        /** The authorization code grant with PKCE (RFC 6749 4.1, RFC 7636). */
        kind: schema.literal("authorization-code"),
    }),
    schema.object({
        /** The client credentials grant (RFC 6749 4.4). */
        kind: schema.literal("client-credentials"),
    }),
    schema.object({
        /** An integration installed on an external account, whose issuer issues its tokens. */
        kind: schema.literal("installation"),
    }),
    schema.object({
        /** The device authorization grant (RFC 8628). */
        kind: schema.literal("device-code"),
    }),
    schema.object({
        /** A token exchanged for another connection's token (RFC 8693). */
        kind: schema.literal("token-exchange"),
        /** The connection whose current access token is the subject token. */
        source: ObjectReference,
    }),
    schema.object({
        /** A TLS client certificate (RFC 8705). */
        kind: schema.literal("mtls"),
    }),
]);
/** How a connection authenticates at its external system. */
export type ConnectionProtocol = schema.Infer<typeof ConnectionProtocol>;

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

/** A kind of protocol a connection authenticates with. */
export type ConnectionProtocolKind = ConnectionProtocol["kind"];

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

/** What a completed authorization granted, its credential already in the vault. */
export const AuthorizationGrant = schema.object({
    /** The request the completion used. */
    request: schema.identifier("authorization-request"),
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

/** The refresh decision of a disconnected connection. */
export const DISCONNECTED: Decision = {
    status: "false",
    reason: "Disconnected",
    message: "disconnected",
};

/** Whether a connection's authorization has a valid token. */
export const AUTHORIZED_CONDITION = "authorized";

/** The controller refreshing a connection's token. */
export const REFRESH_CONTROLLER = "refresh";

/** The integration that a handle's account has at an authorization server. */
const ResolvedIntegration = schema.object({
    /** The integration, null where the account has none. */
    integration: ObjectReference.nullable(),
});

/** One external account's credential, the resource of the connection kind, leased to calls. */
export const connection = defineObject(
    {
        name: "connection",
        plural: "connections",
        title: t`${plural(argument("count"), { one: "connection", other: "connections" })}`,
        icon: "globe",
        scope: [space, account],
        fields: {
            /** How the connection authenticates. */
            protocol: field.json(ConnectionProtocol),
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
            /** When the vault last stored the credential, absent while it stores none. */
            storedAt: field.time().optional(),
            /** The refreshes that failed in a row since the last one that succeeded. */
            failures: field.integer().default(0),
            /** When the controller next refreshes, retries or polls, absent while none is due. */
            renewAt: field.time().optional(),
        },
        access: {
            permissions: {
                read: union(relation(CONSUMER), through("scope", "serve")),
                manage: through("scope", "manage"),
                /** Ask what a new connection of the scope can use. */
                resolve: through("scope", "manage"),
                declare: union(permission("manage"), through("scope", "provision")),
                use: union(relation(CONSUMER), permission("manage")),
                control: through("scope", "provision"),
            },
            reserved: ["use"],
        },
        traits: [
            provisioned({
                kind: ConnectionKind,
                conditions: { [AUTHORIZED_CONDITION]: REFRESH_CONTROLLER },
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
                "protocol",
                "integration",
            ],
        }),
        /** Find the public integration that a handle's account has at an authorization server. */
        resolveIntegration: method.query({
            title: t.context("action")`Find integration`,
            permission: "resolve",
            target: "scope",
            input: schema.object({
                /** The handle, such as the publisher of a bridge. */
                handle: AccountHandle,
                /** The authorization server's issuer identifier. */
                issuer: schema.url({ protocol: /^https$/u }),
            }),
            output: ResolvedIntegration,
            prepared: ResolvedIntegration,
        }),
        /** Replace a supplied credential's material, storing it in the vault first. */
        rotate: method.mutation({
            title: t.context("action")`Rotate`,
            permission: "manage",
            input: schema.object({
                /** The material the connection's kind sends, such as a new API key. */
                material: schema.sensitive(Material),
            }),
            prepared: schema.object({}),
            isPredicted: false,
        }),
        /** Lease the connection's protocol and current credential to a call its egress sends. */
        lease: method.query({
            title: t.context("action")`Lease`,
            permission: "use",
            output: schema.sensitive(ConnectionLease),
            prepared: schema.sensitive(ConnectionLease),
            isAudited: true,
        }),
        /** Start authorizing the external account, answering the page a person approves it on. */
        authorize: method.mutation({
            title: t.context("action")`Authorize`,
            permission: "manage",
            input: schema.object({
                /** The URI the authorization server redirects the person back to. */
                redirectUri: RedirectUri.exactOptional(),
            }),
            output: schema.object({
                /** The page the person approves the authorization on. */
                url: schema.httpUrl(),
                /** The code the person enters on the page, for the device authorization grant. */
                userCode: schema.string().min(1).exactOptional(),
            }),
            prepared: AuthorizationStart,
        }),
        /** Complete the authorization with the authorization server's redirect parameters. */
        complete: method.mutation({
            title: t.context("action")`Complete`,
            permission: "manage",
            input: schema.object({
                /** The redirect's query parameters, its state and code among them. */
                parameters: schema.record(schema.string(), schema.string()),
            }),
            prepared: AuthorizationGrant,
        }),
        /** Disconnect the external account, whose controller revokes the credential. */
        disconnect: method.mutation({
            title: t.context("action")`Disconnect`,
            permission: "manage",
        }),
        /** Remove the connection with its loans, revoking the credential. */
        delete: method.delete({
            title: t.context("action")`Remove`,
            permission: "manage",
            question: t`Remove ${argument("objects")} from Destack?`,
            description: t`Apps keep what they have, and no longer read or change it.`,
            success: t`${argument("objects")} removed`,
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
        row: Pick<Connection, "protocol" | "conditions" | "subject">,
        integrated: { readonly clientId: string } | undefined,
        clientId: string,
    ): string | null {
        const isAuthorized =
            row.protocol.kind === "installation" &&
            Connection.authorization(row)?.status === "true" &&
            integrated?.clientId === clientId;

        return isAuthorized ? row.subject : null;
    },

    /** Require a token exchange's source to be a same-scope connection the caller manages. */
    async requireSource(
        context: MethodCallOf<typeof connection, "create", unknown>,
    ): Promise<void> {
        // check only a token exchange
        const { protocol } = context.input;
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
