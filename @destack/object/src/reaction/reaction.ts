import { intersection, permission, principal, relation, through, union } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { schema } from "@destack/schema";
import { nested } from "../trait/nested.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest emoji in UTF-16 code units: 15, the longest RGI sequence. */
const EMOJI_LENGTH = 15;

/** One principal's emoji reaction to an object. */
export const reaction = defineObject(
    {
        name: "reaction",
        plural: "reactions",
        title: t`${plural(argument("count"), { one: "reaction", other: "reactions" })}`,
        scope: [principal.space],
        fields: {
            /** The author. */
            author: field.subject().caller(),
            /** The emoji. */
            emoji: field.string(schema.emoji().max(EMOJI_LENGTH)),
        },
        constraints: {
            authorEmoji: {
                kind: "unique",
                on: ["parent", "author", "emoji"],
            },
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                write: intersection(relation("author"), through("parent", "react")),
                delete: union(permission("write"), through("parent", "manage")),
            },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "react" })],
    },
    (method) => ({ create: method.create(), delete: method.delete() }),
);
