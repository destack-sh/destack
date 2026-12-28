import type { Crypto, Environment } from "@destack/environment";
import { type JsonObject, schema, type JsonValue } from "@destack/schema";
import { ObjectError } from "../error/index.ts";
import { RequestBody } from "../http/body.ts";
import { HmacKey } from "./hmac.ts";
import { StandardWebhook } from "./standard.ts";
import { WebhookDelivery, type WebhookDescription, type WebhookParameters } from "./webhook.ts";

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
