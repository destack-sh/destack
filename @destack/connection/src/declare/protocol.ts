import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";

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

/** A kind of protocol a connection authenticates with. */
export type ConnectionProtocolKind = ConnectionProtocol["kind"];
