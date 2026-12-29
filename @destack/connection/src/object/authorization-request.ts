import { principal, through } from "@destack/access";
import { Expression, type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import type { Random } from "@destack/environment";
import { Duration, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { RedirectUri } from "../oauth/server.ts";
import { connection } from "./connection.ts";
import { expiring, nested } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** How long an authorization waits for the person: ten minutes. */
const AUTHORIZATION_WINDOW: Duration = { minutes: 10 };

/** How a person authorizes a connection: on an authorization, installation or device page. */
export const AUTHORIZATION_KINDS = ["page", "installation", "device"] as const;

/** The random bytes of a state, 256 bits. */
const STATE_BYTES = 32;

/** A pending authorization of a connection's external account, used once (RFC 9700 4.7). */
export const authorizationRequest = defineObject(
    {
        name: "authorization-request",
        plural: "authorizationRequests",
        title: t`${plural(argument("count"), { one: "authorization request", other: "authorization requests" })}`,
        snapshot: "none",
        fields: {
            /** How the person authorizes: on an authorization, installation or device page. */
            kind: field.enum(AUTHORIZATION_KINDS),
            /** The person authorizing the external account. */
            user: field.reference(principal.user),
            /** The credential the person started with, which completes it. */
            session: field.string(schema.string().min(1)).sensitive(),

            /** The requested scopes. */
            scopes: field.json(schema.array(schema.string().min(1))),

            /** The state the authorization server returns for the request. */
            state: field.string(schema.string().min(1)).optional(),
            /** The URI the server redirects the person back to, for a page or installation. */
            redirectUri: field.string(RedirectUri).optional(),
            /** The PKCE code verifier of the code exchange (RFC 7636), for a page authorization. */
            verifier: field.string(schema.string().min(1)).sensitive().optional(),

            /** The device code the controller polls the token endpoint with (RFC 8628 3.4). */
            deviceCode: field.string(schema.string().min(1)).sensitive().optional(),
            /** The seconds between polls the authorization server asks for (RFC 8628 3.2). */
            interval: field.integer().optional(),
        },
        convert: { 2: { scopes: Expression.json([]) } },
        constraints: {
            state: { kind: "unique", on: ["state"] },
            kind: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            kind: "page",
                            state: { isNotNull: true },
                            redirectUri: { isNotNull: true },
                            verifier: { isNotNull: true },
                            deviceCode: { isNull: true },
                            interval: { isNull: true },
                        },
                        {
                            kind: "installation",
                            state: { isNotNull: true },
                            redirectUri: { isNotNull: true },
                            verifier: { isNull: true },
                            deviceCode: { isNull: true },
                            interval: { isNull: true },
                        },
                        {
                            kind: "device",
                            deviceCode: { isNotNull: true },
                            interval: { isNotNull: true },
                            state: { isNull: true },
                            redirectUri: { isNull: true },
                            verifier: { isNull: true },
                        },
                    ],
                },
            },
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "manage") },
        },
        traits: [
            nested({ in: connection, delete: "cascade", add: "manage" }),
            expiring([{ after: AUTHORIZATION_WINDOW, from: "createdAt" }]),
        ],
    },
    (method) => ({
        /** Record a started authorization of one kind, as the connection package. */
        start: method.create({
            visibility: "package",
            fields: ["user", "session", "scopes"],
            variants: {
                kind: {
                    page: ["state", "redirectUri", "verifier"],
                    installation: ["state", "redirectUri"],
                    device: ["deviceCode", "interval"],
                },
            },
        }),
        /** Record the seconds between polls the server asks for, as the connection package. */
        update: method.update({ visibility: "package", fields: ["interval"] }),
        /** Use the authorization once, as the connection package. */
        delete: method.delete({ visibility: "package" }),
    }),
);
/** A pending authorization of a connection. */
export type AuthorizationRequest = SelectRecord<typeof authorizationRequest.table>;

/** The state of an authorization, which names its connection beside a random secret. */
export const AuthorizationRequest = {
    /** Write the state of a new request of a connection. */
    state({ scope, id }: { readonly scope: string; readonly id: string }, random: Random): string {
        return `${scope}.${id}.${random.bytes(STATE_BYTES).toHex()}`;
    },

    /** Read the connection of a state, undefined for text that is no state. */
    connection(state: string): ObjectReference | undefined {
        const [scope = "", id, secret] = state.split(".");
        const found = schema.identifier("connection").safeParse(id);

        return found.success && secret !== undefined
            ? connection.reference(scope, found.data)
            : undefined;
    },
};
