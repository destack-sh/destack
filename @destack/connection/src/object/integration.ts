import { anyone, contained, none, principal, relation, through, union } from "@destack/access";
import { Expression, type SelectRecord } from "@destack/db";
import { defineObject, field, WebhookDescription } from "@destack/object";
import { AccountHandle } from "@destack/account/address";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { PackageVersion } from "@destack/package";
import { InstallationName } from "@destack/object";
import { ConnectionError } from "../error/error.ts";
import { Token } from "../credential/credential.ts";
import { DeviceRequest, AuthorizationGrant, TokenRevocation } from "../oauth/grant.ts";
import { DeviceAuthorization, RedirectUri } from "../oauth/server.ts";
import { presentable, propagated } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** How a client authenticates at a token endpoint, with the method names of RFC 7591. */
export const CLIENT_AUTHENTICATIONS = [
    "none",
    "client_secret_basic",
    "client_secret_post",
    "private_key_jwt",
] as const;

/** How a client authenticates at a token endpoint. */
export type ClientAuthentication = (typeof CLIENT_AUTHENTICATIONS)[number];

/** The endpoints of an authorization server (RFC 8414 2), and its installation page. */
export const AuthorizationEndpoints = schema.object({
    /** The authorization endpoint, for the authorization code grant. */
    authorization: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** The token endpoint. */
    token: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** The revocation endpoint (RFC 7009). */
    revocation: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** The device authorization endpoint (RFC 8628). */
    deviceAuthorization: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** The dynamic client registration endpoint (RFC 7591). */
    registration: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** The page where a person installs the integration, for app installations. */
    installation: schema.url({ protocol: /^https$/u }).exactOptional(),
    /** Whether the server returns its issuer in authorization responses (RFC 9207). */
    isIssuerReturned: schema.boolean(),
});
/** The endpoints of an authorization server. */
export type AuthorizationEndpoints = schema.Infer<typeof AuthorizationEndpoints>;

/** Who issues an integration's tokens: its authorization server, or a package's installation. */
export const IntegrationIssuer = Object.assign(
    schema.discriminatedUnion("kind", [
        schema.object({
            kind: schema.literal("server"),
            /** The authorization server's issuer identifier (RFC 8414 2). */
            url: schema.url({ protocol: /^https$/u }),
        }),
        schema.object({
            kind: schema.literal("installation"),
            /** The package whose installation issues the tokens, at its registered release. */
            package: PackageVersion,
            /** The issuing installation's name in its space. */
            name: InstallationName,
            /** The issuer object in the installation's space. */
            issuer: ObjectReference,
        }),
    ]),
    {
        /** Read the authorization server's issuer identifier, refusing an installation's issuer. */
        url(issuer: IntegrationIssuer): string {
            if (issuer.kind !== "server") {
                throw ConnectionError.of(
                    "ISSUER_BLOCKED",
                    `cannot use the integration's server tokens: come from installation '${issuer.name}'`,
                );
            }

            return issuer.url;
        },
    },
);
/** Who issues an integration's tokens. */
export type IntegrationIssuer = schema.Infer<typeof IntegrationIssuer>;

/** A dynamically registered client (RFC 7591 3.2.1). */
export const Registration = schema.object({
    /** The name of the provider, the host of its server. */
    title: schema.string().min(1),
    /** The authorization server issuing its tokens. */
    issuer: IntegrationIssuer,
    /** The authorization server's endpoints. */
    endpoints: AuthorizationEndpoints,
    /** The client identifier the server assigned. */
    clientId: schema.string().min(1),
    /** How the client authenticates at the token endpoint. */
    authentication: schema.enum(CLIENT_AUTHENTICATIONS),
    /** The redirect URIs the client registered. */
    redirectUris: schema.array(RedirectUri),
});
/** A client an authorization server registered dynamically. */
export type Registration = schema.Infer<typeof Registration>;

/** The place of a value in a JSON document (RFC 6901). */
const JsonPointer = schema.string().regex(/^(?:\/(?:[^~/]|~[01])*)+$/u);

/** How a provider reports changes of every account to one address. */
export const IntegrationWebhook = schema.object({
    /** The signature of the reports. */
    signature: WebhookDescription.shape.signature,
    /** The account of a report. */
    account: schema.object({
        /** The place in the body. */
        pointer: JsonPointer,
        /** The place in the JSON that the body has there in Base64, absent for plain values. */
        inside: JsonPointer.exactOptional(),
    }),
    /** The account of an access token. */
    identity: schema.object({
        /** The address that returns the account. */
        url: schema.url({ protocol: /^https$/u }),
        /** The place in the answer. */
        pointer: JsonPointer,
    }),
    /** What a watch gives the provider as the receiver, such as a topic. */
    target: schema.string().min(1),
});
/** How a provider reports changes of every account to one address. */
export type IntegrationWebhook = schema.Infer<typeof IntegrationWebhook>;

/** An integration registered at an external authorization server, used by OAuth connections. */
export const integration = defineObject(
    {
        name: "integration",
        plural: "integrations",
        title: t`${plural(argument("count"), { one: "integration", other: "integrations" })}`,
        fields: {
            /** The name of the provider, such as Google. */
            title: field.string(schema.string().min(1)).labeled(t.context("label")`provider`),
            /** Who issues the integration's tokens. */
            issuer: field.json(IntegrationIssuer).hidden(),
            /** The authorization server's endpoints. */
            endpoints: field.json(AuthorizationEndpoints).hidden(),
            /** The client identifier the server assigned. */
            clientId: field.string(schema.string().min(1)).hidden(),
            /** How the client authenticates at the token endpoint. */
            authentication: field.enum(CLIENT_AUTHENTICATIONS).hidden(),
            /** The redirect URIs the client registered. */
            redirectUris: field.json(schema.array(RedirectUri)).hidden(),
            /** The APIs that its tokens may go to, by their base URLs. */
            resources: field
                .json(schema.array(schema.url({ protocol: /^https$/u })))
                .default([])
                .hidden(),
            /** How the provider reports changes, absent for a provider that does not. */
            webhook: field.json(IntegrationWebhook).optional().hidden(),
            /** Whether the owner registered the client or a connection did (RFC 7591). */
            registration: field.enum(["static", "dynamic"]).default("static").hidden(),
        },
        convert: {
            2: {
                title: Expression.coalesce(
                    Expression.scalar(Expression.path(Expression.column("issuer"), "url"), "text"),
                    Expression.column("clientId"),
                ),
            },
        },
        access: {
            relations: {
                public: { subjects: [anyone.all()], grantedBy: null },
                issuer: { subjects: [principal.installation], grantedBy: null },
            },
            permissions: {
                read: union(
                    contained(principal.space),
                    relation("public"),
                    relation("issuer"),
                    through("scope", "serve"),
                ),
                manage: none(),
                /** Find what a new connection of the scope can use. */
                resolve: through("scope", "manage"),
                request: union(contained(principal.installation), relation("public")),
            },
            reserved: ["request"],
        },
        traits: [presentable({ title: "title", icon: true }), propagated({})],
    },
    (method) => ({
        list: method.list(),
        /** Find a handle's public integration at an authorization server, null without one. */
        resolve: method.query({
            title: t.context("action")`Find integration`,
            permission: "resolve",
            target: "scope",
            input: schema.object({
                /** The handle, such as the publisher of a bridge. */
                handle: AccountHandle,
                /** The authorization server's issuer identifier. */
                issuer: schema.url({ protocol: /^https$/u }),
            }),
            output: ObjectReference.nullable(),
            prepared: ObjectReference.nullable(),
        }),
        /** Register an integration, storing the secret its client authenticates with. */
        create: method.create({
            permission: "manage",
            fields: [
                "title",
                "icon",
                "issuer",
                "endpoints",
                "clientId",
                "authentication",
                "redirectUris",
                "resources",
                "webhook",
            ],
            input: schema.object({
                /** The client secret or private key as JWK or PEM text, kept by the connections. */
                secret: schema.sensitive(schema.string().min(1)).exactOptional(),
                /** Whether it serves every space beside its owner's and those below them. */
                isPublic: schema.boolean().exactOptional(),
            }),
            isPredicted: false,
        }),
        /** Register a client at a resource's authorization server, for a space's connection. */
        register: method.create({
            permission: "request",
            fields: [],
            input: schema.object({
                /** The protected resource whose metadata lists the authorization server. */
                resource: schema.url({ protocol: /^https$/u }),
                /** The URI the authorization server redirects the person back to. */
                redirectUri: RedirectUri,
            }),
            prepared: Registration,
            isPredicted: false,
        }),
        /** Read the client that a connection of another space registered. */
        registration: method.query({
            title: t.context("action")`Read registration`,
            isHidden: true,
            permission: "request",
            output: Registration,
        }),
        /** Start a device authorization for another space's connection (RFC 8628 3.1). */
        authorizeDevice: method.query({
            title: t.context("action")`Authorize device`,
            isHidden: true,
            permission: "request",
            input: schema.object({
                /** The scopes and resource asked for. */
                request: DeviceRequest,
            }),
            output: schema.sensitive(DeviceAuthorization),
            prepared: schema.sensitive(DeviceAuthorization),
            isAudited: true,
        }),
        /** Request a token for another space's connection as the client (RFC 6749 3.2). */
        requestToken: method.query({
            title: t.context("action")`Request token`,
            isHidden: true,
            permission: "request",
            input: schema.object({
                /** The grant proving possession of the connection's authorization. */
                grant: schema.sensitive(AuthorizationGrant),
            }),
            output: schema.sensitive(Token),
            prepared: schema.sensitive(Token),
            isAudited: true,
        }),
        /** Revoke a token of another space's connection as the client (RFC 7009 2.1). */
        revokeToken: method.query({
            title: t.context("action")`Revoke token`,
            isHidden: true,
            permission: "request",
            input: schema.object({
                /** The token revoked. */
                revocation: schema.sensitive(TokenRevocation),
            }),
            output: schema.object({}),
            prepared: schema.object({}),
            isAudited: true,
        }),
        /** Report the changes of an account to another space's connection, for a week. */
        watch: method.mutation({
            permission: "request",
            input: schema.object({
                /** An access token of the account. */
                token: schema.sensitive(schema.string().min(1)),
                /** The connection, in the space of the caller. */
                connection: ObjectReference,
            }),
            output: schema.object({}),
            prepared: schema.object({
                /** The digest of the account. */
                account: schema.string().min(1),
            }),
            isPredicted: false,
        }),
        update: method.update({
            permission: "manage",
            fields: ["title", "icon", "endpoints", "redirectUris", "resources", "webhook"],
        }),
        delete: method.delete({ permission: "manage" }),
    }),
);
/** A registered integration. */
export type Integration = SelectRecord<typeof integration.table>;
