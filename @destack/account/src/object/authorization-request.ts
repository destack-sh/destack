import { ConsentRequest } from "../authentication/request.ts";
import { Denial, none, principal } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { expiring } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** The prompts a client may ask for (OIDC Core 3.1.2.1), one account per browser selecting none. */
export const Prompt = schema.enum(["none", "login", "consent"]);
/** A prompt a client may ask for. */
export type Prompt = schema.Infer<typeof Prompt>;

/** A validated authorization request a browser continues by reference (RFC 9126 request_uri). */
export const authorizationRequest = defineObject(
    {
        name: "authorization-request",
        plural: "authorizationRequests",
        title: t`${plural(argument("count"), { one: "authorization request", other: "authorization requests" })}`,
        scope: "universe",
        fields: {
            /** The client asking: an application's public client identifier or a device's. */
            clientId: field.string(),
            /** The registered redirect the code returns to. */
            redirectUri: field.string(schema.url()),
            /** The asked OAuth scopes. */
            scopes: field.json(schema.array(schema.string())),
            /** The client's opaque value, returned with the code or the error. */
            state: field.string().optional(),
            /** The client's value the ID token repeats (OIDC Core 3.1.2.1). */
            nonce: field.string().optional(),
            /** The S256 challenge of the client's code verifier (RFC 7636). */
            codeChallenge: field.string(),
            /** The package the tokens are for, as its resource (RFC 8707). */
            resource: field.string().optional(),
            /** The prompts the client asked for (OIDC Core 3.1.2.1). */
            prompts: field.json(schema.array(Prompt)),
            /** The longest age of the person's sign-in, in milliseconds (OIDC Core max_age). */
            maxAge: field.integer().optional(),
            /** The lowest assurance level the person's sign-in meets, from its acr_values. */
            assurance: field.integer().optional(),
            /** The package whose call the sign-in confirms, absent for a sign-in alone. */
            packageId: field.string(PackageId).optional(),
            /** The refused call the sign-in confirms, as the computer signed it. */
            denial: field.json(Denial).optional(),
            /** The computer that signed the request, absent for none. */
            machine: field.reference(principal.machine).optional(),
            /** The grant its client asks for, absent for none. */
            grant: field.json(ConsentRequest).optional(),
            /** When the request lapses. */
            expiresAt: field.time(),
        },
        constraints: { expiry: { kind: "index", on: ["expiresAt"] } },
        access: {
            permissions: { create: none(), delete: none() },
        },
        traits: [expiring([{ after: { milliseconds: 0 }, from: "expiresAt" }])],
    },
    (method) => ({
        /** Store a request for the browser to continue after sign-in or consent. */
        create: method.create({
            fields: [
                "clientId",
                "redirectUri",
                "scopes",
                "state",
                "nonce",
                "codeChallenge",
                "resource",
                "prompts",
                "maxAge",
                "assurance",
                "packageId",
                "denial",
                "machine",
                "grant",
                "expiresAt",
            ],
            visibility: "package",
            isPredicted: false,
        }),
        /** Remove a request once the person decided on it. */
        delete: method.delete({ visibility: "package" }),
    }),
);
/** A stored authorization request. */
export type AuthorizationRequest = SelectRecord<typeof authorizationRequest.table>;
