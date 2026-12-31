import { intersection, principal, resource, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { Layout } from "../presentation/layout.ts";
import { archivable, authored, nested, presentable, searchable } from "../trait/index.ts";

/** The longest tag name, as long as a short phrase such as Waiting on Ines. */
const NAME_LENGTH = 100;

/** The tags of the space, in no other object. */
const TOP = { "parent-id": { isNull: true } } as const;

/** A label people put on objects, such as Q4 launch, of the space or of one object in it. */
export const tag = defineObject(
    {
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
        scope: [principal.space],
        fields: {
            /** The tag's name. */
            name: field
                .string(schema.string().min(1).max(NAME_LENGTH))
                .labeled(t.context("label")`name`),
        },
        constraints: {
            once: {
                kind: "index",
                on: ["scope", "parent", "name"],
                unique: true,
                nullsNotDistinct: true,
            },
        },
        access: {
            attributes: { "parent-id": "string" },
            permissions: {
                read: union(
                    intersection(resource(TOP), through("scope", "read")),
                    through("parent", "read"),
                ),
                write: union(
                    intersection(resource(TOP), through("scope", "write")),
                    through("parent", "write"),
                ),
            },
        },
        traits: [
            authored({ by: "write" }),
            presentable({
                icon: true,
                color: true,
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`Tags`,
                        icon: "tag",
                        orderBy: { name: "asc" },
                        display: { kind: "table" },
                        fields: [],
                    }),
                ],
            }),
            nested({ in: "any", optional: true, add: "write" }),
            searchable({ text: ["name"], sort: ["name"] }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New tag` }),
        update: method.update(),
    }),
);
