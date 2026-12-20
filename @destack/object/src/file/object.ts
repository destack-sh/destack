import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested } from "../trait/nested.ts";
import { presentable } from "../trait/presentable.ts";
import { tracked } from "../trait/tracked.ts";

/** The longest file name, as most file systems store it. */
const NAME_LENGTH = 255;

/** A file on any object, such as an image in a page's text or a document on a task. */
export const file = defineObject(
    {
        name: "file",
        plural: "files",
        icon: "file",
        title: t`${plural(argument("count"), { one: "file", other: "files" })}`,
        scope: [principal.space],
        fields: {
            /** The bytes, with their name, media type and size. */
            content: field.file().labeled(t.context("label")`file`, "file"),
            /** The name, the sent file's name by default. */
            name: field
                .string(schema.string().min(1).max(NAME_LENGTH))
                .labeled(t.context("label")`name`),
            /** The description, such as an image's alt text. */
            description: field
                .string()
                .default("")
                .labeled(t.context("label")`description`),
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                write: through("parent", "write"),
            },
        },
        traits: [
            tracked({ by: "read" }),
            nested({ in: "any", add: "write" }),
            presentable({ title: "name", subtitle: "description", cover: { field: "content" } }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write", fields: ["content", "name", "description"] }),
        update: method.update({ fields: ["name", "description"] }),
        delete: method.delete({
            key: ["parent", "id"],
            title: t.context("action")`Delete file`,
        }),
    }),
);
