import { space } from "@destack/account/object";
import { principal, relation, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    customizable,
    defineObject,
    field,
    nested,
    numbered,
    RICH_TEXT,
    tracked,
} from "@destack/object";
import { schema } from "@destack/schema";
import { shareable } from "@destack/object";

/** Remarks on cards, whose mentions notify the people they name. */
export const remark = defineObject(
    {
        name: "remark",
        plural: "remarks",
        title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
        scope: space,
        fields: {
            /** The principal who wrote the remark. */
            author: field.subject().caller(),
            /** The text, with its mentions. */
            body: field.text(RICH_TEXT),
        },
        access: {
            permissions: { read: through("parent", "read"), remark: through("parent", "remark") },
        },
        traits: [
            tracked({ by: "read" }),
            nested({
                in: "any",
                add: "remark",
            }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "remark", fields: ["body"] }),
        update: method.update({ permission: "remark", fields: [] }),
    }),
);

/** Cards their owner shares with viewers, who remark on them. */
export const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            /** The principal who created the card. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        attachments: [remark.attach({ by: "read" })],
        access: {
            relations: { viewer: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("owner"), relation("viewer")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [
            shareable({ by: "manage" }),
            tracked({ by: "read" }),
            numbered({ defaultKey: "CARD", identifier: "live" }),
            customizable(),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title", "properties"] }),
    }),
);

/** The remarks, whose code runs in the board's sandbox. */
export const remarks = remark.implement({
    methods: {
        create: async (call, next) => {
            // refuse an empty remark
            const body = call.input["body"];
            if (!Array.isArray(body) || body.length === 0) {
                throw new TypeError("cannot remark: the body is empty");
            }

            return next();
        },
    },
});
