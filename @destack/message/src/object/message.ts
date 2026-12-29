import type { Environment } from "@destack/environment";
import { Expression, type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import * as identity from "@destack/identity";
import { Retention, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { EmailContent, ObjectDestination, PersonDestination } from "../email/message.ts";
import { PushContent, PushDestination } from "../push/message.ts";
import { WebhookContent, WebhookDestination } from "../webhook/message.ts";
import { RefusalReason } from "../error/error.ts";
import { controlled, expiring } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** The label the message key pair derives under from an identity's root secret. */
const MESSAGE_LABEL = { label: "@destack/message/key", context: "" } as const;

/** The states of a message: sending, sent, shown on its client, or failed. */
export const MESSAGE_STATES = ["pending", "sent", "delivered", "failed"] as const;

/** The desktop client a message shows on. */
export const DesktopDestination = schema.object({
    /** The desktop channel. */
    channel: schema.literal("desktop"),
    /** The signed-in native client. */
    client: schema.identifier("client"),
});

/** The schema of a destination. */
const DestinationSchema = schema.union([
    PersonDestination,
    ObjectDestination,
    PushDestination,
    WebhookDestination,
    DesktopDestination,
]);

/** Where a message goes: a person's or an object's email, a browser, a webhook or a desktop. */
export const Destination = Object.assign(DestinationSchema, {
    /** Key a destination by its channel and its person, object or client. */
    key(to: Destination): string {
        // key a desktop or a browser by its client, and an email by its person or object
        if (to.channel === "desktop") {
            return `desktop:${to.client}`;
        } else if (to.channel === "email") {
            return `email:${"user" in to ? to.user : ObjectReference.key(to.object)}`;
        } else if (to.channel === "push") {
            return `push:${to.client}`;
        }
        // key a webhook by its channel alone
        else {
            return "webhook";
        }
    },

    /** Report whether two destinations reach the same person or client. */
    same(left: Destination, right: Destination): boolean {
        return Destination.key(left) === Destination.key(right);
    },
});
/** Where a message goes. */
export type Destination = schema.Infer<typeof DestinationSchema>;

/** What a message says: an email's subject and bodies, a push payload, or a webhook event. */
export const Content = schema.union([EmailContent, PushContent, WebhookContent]);
/** What a message says on its channel. */
export type Content = schema.Infer<typeof Content>;

/** The installation's message key, which seals each message's content until it is sent. */
export class MessageKey {
    /** The key pair, its private half derived only where the installation serves. */
    readonly #recipient: identity.Recipient;

    /** Wrap a message key pair. */
    private constructor(recipient: identity.Recipient) {
        this.#recipient = recipient;
    }

    /** Derive the installation's message key from its keys, stable until they change. */
    static async derive(
        root: Pick<identity.Deriver, "derivePrivateKey">,
        environment: Pick<Environment, "crypto" | "random">,
    ): Promise<MessageKey> {
        return new MessageKey(await identity.Recipient.derive(root, MESSAGE_LABEL, environment));
    }

    /** Seal a message's content to the key, as a compact JWE bound to the message's scope. */
    seal(content: Content, scope: string): Promise<identity.Ciphertext> {
        const plaintext = new TextEncoder().encode(JSON.stringify(Content.parse(content)));

        return this.#recipient.seal(plaintext, MessageKey.#context(scope));
    }

    /** Open the content of a message of a scope with the private half. */
    async open(sealed: identity.Ciphertext, scope: string): Promise<Content> {
        const plaintext = await this.#recipient.open(sealed, MessageKey.#context(scope));

        return Content.parse(JSON.parse(new TextDecoder().decode(plaintext)));
    }

    /** Bind sealed content to the scope of its message, so no other scope's message opens it. */
    static #context(scope: string): identity.Label {
        return { label: "@destack/message/content", context: scope };
    }
}

/** Why a provider refused a message: the reason, with the provider's own code apart. */
export const Refusal = schema.object({
    /** The reason, such as RECIPIENT_GONE. */
    reason: RefusalReason,
    /** The provider's own code, such as an HTTP status or an AWS error code, absent without one. */
    code: schema.string().min(1).exactOptional(),
    /** The provider's message. */
    message: schema.string(),
});
/** Why a provider refused a message. */
export type Refusal = schema.Infer<typeof Refusal>;

/** Whether a message's provider sent it. */
export const SENT_CONDITION = "sent";

/** The provider's controller sending messages. */
export const SEND_CONTROLLER = "send";

/** The reason of a message a provider deferred, which its controller tries again. */
export const RETRYING = "Retrying";

/** An email to the person of the home, whose identifier ends with the same UUID as the home's. */
const HOME_EMAIL = Expression.object({
    channel: Expression.literal("email"),
    user: Expression.replace(Expression.column("scope"), "space-", "user-"),
});

/** One message on one channel to one recipient, which the channel's provider sends at once. */
export const message = defineObject(
    {
        name: "message",
        plural: "messages",
        title: t`${plural(argument("count"), { one: "message", other: "messages" })}`,
        restore: "none",
        fields: {
            /** Where it goes. */
            to: field.json(Destination),
            /** The object it is sent for, a notification or an endpoint. */
            source: field.reference(),

            /** Whether it is sending, went out, reached its client, or failed. */
            status: field.enum(MESSAGE_STATES).default("pending"),
            /** The content sealed to the installation's message key, absent for a desktop. */
            ciphertext: field.string(identity.Ciphertext).sensitive().optional(),
            /** When it settled, absent while it sends. */
            settledAt: field.time().optional(),
            /** When the next attempt is due after a temporary refusal, absent once settled. */
            retryAt: field.time().optional(),
        },
        // email the person of the home for the second edition
        convert: {
            2: {
                to: Expression.case(
                    Expression.scalar(Expression.path(Expression.column("to"), "channel"), "text"),
                    [{ when: "email", then: HOME_EMAIL }],
                    Expression.column("to"),
                ),
            },
        },
        constraints: {
            source: {
                kind: "index",
                on: ["source", "createdAt"],
            },
            pending: {
                kind: "check",
                condition: {
                    OR: [
                        { status: { ne: "pending" } },
                        { ciphertext: { isNotNull: true }, settledAt: { isNull: true } },
                    ],
                },
            },
            settled: {
                kind: "check",
                condition: {
                    OR: [
                        { status: "pending" },
                        { settledAt: { isNotNull: true }, retryAt: { isNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: ["read", "create", "email"],
        },
        traits: [
            controlled(),
            expiring([
                {
                    after: Retention.week,
                    from: "settledAt",
                    where: { status: { in: ["sent", "delivered", "failed"] } },
                },
            ]),
        ],
    },
    (method) => ({
        /** Send a message through its channel's provider, or show a desktop one at once. */
        create: method.create({
            fields: ["to", "source"],
            input: schema.object({
                /** What it says, absent for a desktop. */
                content: schema.sensitive(Content).exactOptional(),
            }),
            isPredicted: false,
        }),
        /** Read the VAPID key a scope's pushes are signed with, which browsers subscribe with. */
        serverKey: method.query({
            title: t`Read server key`,
            permission: "read",
            target: "scope",
            output: schema.object({
                /** The key, an uncompressed P-256 point in base64url (RFC 8292 3.2). */
                key: schema.string(),
            }),
        }),
        /** Record a desktop client showing a sent message, as its receipt. */
        receive: method.mutation({ permission: "read" }),
    }),
);
/** A message as its table stores it. */
export type Message = SelectRecord<typeof message.table>;
