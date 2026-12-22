import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, link, mergeable, presentable, trashable } from "@destack/object";

/** A person, linked to anything directly and to other people as their manager or partner. */
export const person = defineObject(
    {
        name: "person",
        plural: "people",
        icon: "circle-user",
        title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
        scope: [principal.space],
        fields: {
            /** The person's name. */
            name: field.string().labeled(t.context("label")`name`),
            /** The person's job. */
            jobTitle: field
                .string()
                .optional()
                .labeled(t.context("label")`job title`),
            /** The city the person lives in. */
            city: field
                .string()
                .optional()
                .labeled(t.context("label")`city`),
        },
        attachments: [
            link.attach({
                by: "write",
                kinds: {
                    manager: {
                        title: t.context("option")`Manager`,
                        inverse: t.context("option")`Manages`,
                        types: { target: ["self"] },
                    },
                    partner: {
                        title: t.context("option")`Partner`,
                        types: { target: ["self"] },
                    },
                },
            }),
        ],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({ title: "name" }),
            trashable({ within: { days: 30 }, by: "write" }),
            mergeable({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create() }),
);
