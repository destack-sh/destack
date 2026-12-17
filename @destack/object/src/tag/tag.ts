import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { archivable, authored, nested, presentable, searchable } from "../trait/index.ts";

/** The longest tag name, as long as a short phrase such as Waiting on Ines. */
const NAME_LENGTH = 100;

/** A label people put on objects of any type in a space, such as Q4 launch. */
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
            once: { kind: "index", on: ["scope", "name"], unique: true },
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            authored({ by: "write" }),
            presentable({ icon: true, color: { unset: "id" } }),
            nested({ in: "self", optional: true, add: "write" }),
            searchable({ text: ["name"], sort: ["name"] }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New tag` }),
        update: method.update(),
    }),
);
