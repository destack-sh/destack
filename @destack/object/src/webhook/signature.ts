import type { Crypto, Environment } from "@destack/environment";
import { Jwks, JwsAlgorithm, Jwt } from "@destack/identity";
import { IdentityError } from "@destack/identity/error";
import { Digest, type JsonObject, schema, type JsonValue } from "@destack/schema";
import { ObjectError } from "../error/index.ts";
import { RequestBody } from "../http/body.ts";
import { HmacKey } from "./hmac.ts";
import { StandardWebhook } from "./standard.ts";
import { WebhookDelivery, type WebhookDescription, type WebhookParameters } from "./webhook.ts";

/** The longest time between two reads of a sender's public keys, in milliseconds. */
const KEY_CACHE_MILLISECONDS = 60 * 60_000;

/** The longest wait for a sender's public keys, and the pause after a read, in milliseconds. */
const KEY_TIMEOUT_MILLISECONDS = 5000;

/** The seconds that a sender's clock may differ. */
const CLOCK_TOLERANCE_SECONDS = 60;

/** The scheme of an authorization header with a token (RFC 6750 2.1). */
const BEARER = /^Bearer +(\S+)$/iu;

/** A signed webhook message. */
export interface WebhookMessage {
    /** The delivery identifier. */
    readonly id: string;
    /** The event type. */
    readonly event: string;
    /** The exact body bytes as text. */
    readonly body: string;
    /** The sending time, in UTC epoch milliseconds. */
    readonly sentAt: number;
}

/** Verify a request's signature by any of a webhook's secrets, and read its delivery. */
export type WebhookVerifier = (
    request: Request,
    secrets: readonly [string, ...string[]],
    parameters: WebhookParameters,
    now: number,
) => Promise<WebhookDelivery>;

/** A webhook signature scheme. */
export interface WebhookSignature {
    /** The scheme's name in the manifest. */
    readonly name: string;
    /** The scheme's options in the manifest. */
    readonly options: JsonObject;
    /** Sign a message with the secret it shares with the sender, returning the headers. */
    readonly sign: (message: WebhookMessage, secret: string, crypto: Crypto) => Promise<Headers>;
    /** Build the verifier of an installation's deliveries in the installation's environment. */
    readonly verifier: (environment: Environment) => WebhookVerifier;
}

/** The schemes in manifests, and what every scheme reads. */
export const WebhookSignature = {
    /** Read a scheme of this package from a manifest. */
    of({ name, options }: WebhookDescription["signature"]): WebhookSignature {
        if (name === "standard") {
            return new StandardSignature();
        } else if (name === "token") {
            return new TokenSignature(TokenOptions.parse(options));
        } else if (name === "jwt") {
            return new JwtSignature(JwtOptions.parse(options));
        }

        throw ObjectError.of(
            "DECLARATION_INVALID",
            `signature scheme '${name}' is invalid: unknown`,
        );
    },

    /** Parse a verified body as JSON, null for an empty one. */
    payload(body: string): JsonValue {
        if (body === "") {
            return null;
        }

        try {
            return schema.json().parse(JSON.parse(body));
        } catch {
            throw ObjectError.of("BODY_INVALID", "webhook body is invalid: must be JSON");
        }
    },
};

/** The options of a token scheme. */
const TokenOptions = schema.object({
    /** The header with the secret. */
    header: schema.string().min(1),
    /** The headers that together identify a delivery at its path. */
    id: schema.array(schema.string().min(1)).min(1),
});

/** The secret itself in a header, for senders that sign nothing. */
export class TokenSignature implements WebhookSignature {
    /** The scheme's name. */
    readonly name: string;
    /** The scheme's options. */
    readonly options: schema.Infer<typeof TokenOptions>;

    /** Create the scheme of a sender's headers. */
    constructor(options: schema.Infer<typeof TokenOptions>) {
        this.name = "token";
        this.options = options;
    }

    /** Send the secret and the identifier in their headers. */
    sign(message: WebhookMessage, secret: string): Promise<Headers> {
        // send the secret
        const { header, id } = this.options;
        const headers = new Headers({ [header]: secret });

        // send the identifier
        const words = message.id.split(" ");
        for (const [index, name] of id.entries()) {
            headers.set(name, words[index] ?? "");
        }

        return Promise.resolve(headers);
    }

    /** Verify deliveries on an environment's crypto. */
    verifier({ crypto }: Environment): WebhookVerifier {
        return async (request, secrets, parameters, receivedAt) => {
            // compare digests, whose time does not depend on the token
            const encoder = new TextEncoder();
            const token = encoder.encode(request.headers.get(this.options.header) ?? "");
            let isSigned = false;
            for (const secret of secrets) {
                const expected = encoder.encode(secret);
                const key = await HmacKey.of(expected, crypto);
                isSigned = (await key.verify(await key.sign(expected), token)) || isSigned;
            }
            if (!isSigned) {
                throw ObjectError.of(
                    "SIGNATURE_UNAUTHENTICATED",
                    "authentication required: webhook token does not match",
                );
            }

            // read the identifier
            const words = this.options.id.map((name) => {
                const word = request.headers.get(name) ?? "";
                if (word === "") {
                    throw ObjectError.of(
                        "SIGNATURE_UNAUTHENTICATED",
                        `authentication required: webhook header '${name}' is missing`,
                    );
                }

                return word;
            });
            const id = words.join(" ");

            // read the body
            const payload = WebhookSignature.payload(
                await RequestBody.text(request, "a webhook delivery"),
            );

            return WebhookDelivery.parse({ id, event: null, payload, parameters, receivedAt });
        };
    }
}

/** The options of a JWT scheme. */
const JwtOptions = schema.object({
    /** The issuer of the sender's tokens. */
    issuer: schema.string().min(1),
    /** The URL of the issuer's public keys. */
    keys: schema.url({ protocol: /^https$/u }),
    /** The algorithms of the signatures. */
    algorithms: schema.array(JwsAlgorithm).min(1),
    /** The audience of the tokens. */
    audience: schema.string().min(1),
    /** The further claims of the sender, such as its email address. */
    claims: schema.record(schema.string(), schema.union([schema.string(), schema.boolean()])),
});

/** A JWT of the sender as bearer token (RFC 7519), verified with the public keys of its issuer. */
export class JwtSignature implements WebhookSignature {
    /** The scheme's name. */
    readonly name: string;
    /** The scheme's options. */
    readonly options: schema.Infer<typeof JwtOptions>;

    /** Create the scheme of a sender's tokens. */
    constructor(options: schema.Infer<typeof JwtOptions>) {
        this.name = "jwt";
        this.options = options;
    }

    /** Refuse to sign, as only the issuer has the private key. */
    sign(): Promise<Headers> {
        return Promise.reject(
            ObjectError.of(
                "SECRET_BLOCKED",
                `cannot sign a webhook message: only issuer '${this.options.issuer}' signs`,
            ),
        );
    }

    /** Verify deliveries with the issuer's keys, read again after an hour. */
    verifier(environment: Environment): WebhookVerifier {
        // read the keys from public addresses
        const { issuer, audience, algorithms, claims: expected } = this.options;
        const { crypto, network } = environment;
        const keys = Jwks.remote(
            new URL(this.options.keys),
            {
                fetch: (request) => network.fetch(request, { isPublicOnly: true }),
                maxAge: KEY_CACHE_MILLISECONDS,
                cooldown: KEY_TIMEOUT_MILLISECONDS,
                timeout: KEY_TIMEOUT_MILLISECONDS,
            },
            environment,
        );

        return async (request, _secrets, parameters, receivedAt) => {
            // verify the token
            const [, token] = BEARER.exec(request.headers.get("authorization") ?? "") ?? [];
            if (token === undefined) {
                throw ObjectError.of(
                    "SIGNATURE_UNAUTHENTICATED",
                    "authentication required: webhook token is missing",
                );
            }
            const options = {
                issuer,
                audience,
                algorithms,
                requiredClaims: ["exp", ...Object.keys(expected)],
                clockTolerance: CLOCK_TOLERANCE_SECONDS,
                now: receivedAt,
            };
            const { claims } = await Jwt.verify(token, keys, options, crypto);

            // compare the further claims
            const given = new Map<string, unknown>(Object.entries(claims));
            for (const [name, value] of Object.entries(expected)) {
                if (given.get(name) !== value) {
                    throw IdentityError.of(
                        "CLAIM_UNAUTHENTICATED",
                        `authentication required: claim '${name}' does not match`,
                    );
                }
            }

            // identify the delivery by its body, the same for each try
            const body = await RequestBody.bytes(request, "a webhook delivery");
            const id = await Digest.of(body, crypto);
            const payload = WebhookSignature.payload(new TextDecoder().decode(body));

            return WebhookDelivery.parse({ id, event: null, payload, parameters, receivedAt });
        };
    }
}

/** The Standard Webhooks signature over `id.timestamp.body`. */
export class StandardSignature implements WebhookSignature {
    /** The scheme's name. */
    readonly name: string;
    /** The scheme's options, none. */
    readonly options: JsonObject;

    /** Create the Standard Webhooks scheme. */
    constructor() {
        this.name = "standard";
        this.options = {};
    }

    /** Sign the identifier, sending time in whole seconds and body. */
    async sign(message: WebhookMessage, secret: string, crypto: Crypto): Promise<Headers> {
        const timestamp = Math.floor(message.sentAt / 1000);
        const webhook = await StandardWebhook.of([secret], crypto);

        return webhook.sign({ id: message.id, timestamp, body: message.body });
    }

    /** Verify deliveries on an environment's crypto. */
    verifier(environment: Environment): WebhookVerifier {
        return (request, secrets, parameters, now) =>
            this.verify(request, secrets, parameters, now, environment.crypto);
    }

    /** Verify a delivery's signature by any secret, and read its event type. */
    async verify(
        request: Request,
        secrets: readonly [string, ...string[]],
        parameters: WebhookParameters,
        now: number,
        crypto: Crypto,
    ): Promise<WebhookDelivery> {
        // verify the signature with the webhook's secrets
        const webhook = await StandardWebhook.of(secrets, crypto);
        const { id, body } = await webhook.verify(request, now);

        // read the event type
        const payload = WebhookSignature.payload(body);
        const event = schema
            .object({ type: schema.string().min(1) })
            .loose()
            .safeParse(payload);
        if (!event.success) {
            throw ObjectError.of(
                "EVENT_TYPE_REQUIRED",
                "standard webhook payload type is required",
            );
        }

        return WebhookDelivery.parse({
            id,
            event: event.data.type,
            payload,
            parameters,
            receivedAt: now,
        });
    }
}
