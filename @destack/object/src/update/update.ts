import { intersection, principal, relation, through, union, permission } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { nested } from "../trait/nested.ts";
import { presentable } from "../trait/presentable.ts";
import { tracked } from "../trait/tracked.ts";
import { reaction } from "../reaction/reaction.ts";

/** A post on how an object's work goes: its health and a note, newest first on its host. */
export const update = defineObject(
    {
        name: "update",
        plural: "updates",
        title: t`${plural(argument("count"), { one: "update", other: "updates" })}`,
        icon: "megaphone",
        scope: [principal.space],
        fields: {
            /** The author. */
            author: field
                .subject()
                .caller()
                .labeled(t.context("label")`author`),
            /** How the work goes. */
            health: field
                .enum({
                    onTrack: {
                        title: t.context("option")`On track`,
                        icon: "circle-check",
                        color: "green",
                    },
                    atRisk: {
                        title: t.context("option")`At risk`,
                        icon: "circle-dashed",
                        color: "yellow",
                    },
                    offTrack: {
                        title: t.context("option")`Off track`,
                        icon: "circle-x",
                        color: "red",
                    },
                })
                .labeled(t.context("label")`health`),
            /** The note, with its marks and mentions. */
            body: field.text(RICH_TEXT).labeled(t.context("label")`update`),
            /** The number of reactions. */
            reactionCount: field.rollup("count", "reactions").hidden(),
        },
        attachments: [reaction.attach({ by: "read" })],
        access: {
            permissions: {
                read: through("parent", "read"),
                create: through("parent", "announce"),
                write: intersection(relation("author"), through("parent", "write")),
                delete: union(permission("write"), through("parent", "manage")),
            },
            reserved: ["write"],
        },
        traits: [
            tracked({ by: "read" }),
            nested({ in: "any", add: "announce", on: { trait: "authored", by: "read" } }),
            presentable({ card: ["parent", "author", "health", "body"] }),
        ],
    },
    (method) => ({
        create: method.create({
            permission: "create",
            fields: ["health", "body"],
            title: t.context("action")`Post update`,
        }),
        // edit the body through the text's edit method, which the update's permission allows
        update: method.update({ fields: ["health"] }),
        delete: method.delete(),
    }),
);
