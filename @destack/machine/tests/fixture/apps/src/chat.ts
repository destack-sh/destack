import { space } from "@destack/account/object";
import { through, intersection, relation, principal, union } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { nested, shareable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** What a channel member's presence shows. */
const PRESENCE_STATES = ["viewing", "typing", "idle"] as const;

/** A member's presence on an object, kept in memory while they are connected. */
export const presence = defineObject(
    {
        name: "presence",
        plural: "presences",
        title: t`${plural(argument("count"), { one: "presence", other: "presences" })}`,
        scope: space,
        storage: "ephemeral",
        fields: {
            /** The present principal. */
            principal: field.subject().caller(),
            /** What the principal does. */
            status: field.enum(PRESENCE_STATES),
        },
        constraints: {
            writer: {
                kind: "unique",
                on: ["parent", "principal", "writerId"],
            },
        },
        access: {
            permissions: {
                read: through("parent", "join"),
                write: intersection(relation("principal"), through("parent", "join")),
            },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "join" })],
    },
    (method) => ({
        create: method.create({ fields: ["status"] }),
        update: method.update({ fields: ["status"] }),
    }),
);

/** A chat channel, whose members read and post its messages. */
export const channel = defineObject(
    {
        name: "channel",
        plural: "channels",
        title: t`${plural(argument("count"), { one: "channel", other: "channels" })}`,
        scope: space,
        fields: {
            /** The principal who created the channel. */
            owner: field.subject().caller(),
            /** The channel's name. */
            name: field.string(schema.string().min(1).max(100)),
        },
        attachments: [presence.attach({ by: "read" })],
        access: {
            relations: { member: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("owner"), relation("member")),
                write: union(relation("owner"), relation("member")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({ create: method.create({ permission: "manage", fields: ["name"] }) }),
);

/** A message posted to a channel. */
export const message = defineObject(
    {
        name: "message",
        plural: "messages",
        title: t`${plural(argument("count"), { one: "message", other: "messages" })}`,
        scope: space,
        fields: {
            /** The principal who posted the message. */
            author: field.subject().caller(),
            /** The message's text. */
            text: field.string(schema.string().min(1).max(4000)),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: channel, delete: "cascade", add: "write" })],
    },
    (method) => ({ create: method.create({ fields: ["text"] }) }),
);
