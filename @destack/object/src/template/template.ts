import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema, Timing } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { presentable } from "../trait/index.ts";
import { TEMPLATE, TEMPLATE_TITLE_LENGTH } from "../trait/templated.ts";

/** A saved object people create copies of, such as a bug report with its checklist. */
export const template = defineObject(
    {
        name: TEMPLATE,
        plural: "templates",
        title: t`${plural(argument("count"), { one: "template", other: "templates" })}`,
        scope: [principal.space],
        fields: {
            /** What people pick the template by. */
            title: field
                .string(schema.string().min(1).max(TEMPLATE_TITLE_LENGTH))
                .labeled(t.context("label")`title`),
            /** The type of the objects it creates. */
            of: field.type().immutable().hidden(),
            /** The object each use copies, which belongs to the template. */
            root: field.reference().immutable().hidden(),
            /** The fields each use computes, as an input with variables. */
            values: field.json(schema.record(schema.string(), schema.json())),
            /** Whether creations of its type copy it unless they pick another. */
            isDefault: field.boolean().default(false).hidden(),
            /** When the template creates objects by itself, never when absent. */
            timing: field
                .json(Timing)
                .optional()
                .labeled(t.context("label")`schedule`, "repeat"),
            /** When the template next creates an object. */
            nextAt: field
                .time()
                .optional()
                .labeled(t.context("label")`next`, "calendar-clock"),
        },
        constraints: {
            default: {
                kind: "index",
                on: ["scope", "of"],
                unique: true,
                where: { isDefault: true },
            },
        },
        access: {
            permissions: { read: through("root", "read"), write: through("root", "write") },
        },
        traits: [presentable({ icon: true })],
    },
    (method) => ({
        create: method.create({
            visibility: "installation",
            fields: ["title", "root", "values"],
        }),
        update: method.update({ fields: ["title", "values"] }),
        delete: method.delete(),
        setDefault: method.mutation({
            title: t.context("action")`Use as default`,
            success: t`${argument("objects")} used as default`,
            failure: t`Could not use ${argument("objects")} as default`,
            icon: "star",
            permission: "write",
            isPredicted: false,
        }),
        repeat: method.mutation({
            title: t.context("action")`Repeat`,
            success: t`Repeat of ${argument("objects")} changed`,
            failure: t`Could not change the repeat of ${argument("objects")}`,
            icon: "repeat",
            permission: "write",
            isPredicted: false,
            input: { timing: field.json(Timing).optional() },
        }),
        use: method.mutation({
            permission: "write",
            visibility: "package",
            isPredicted: false,
        }),
        clearDefault: method.mutation({
            title: t.context("action")`Stop using as default`,
            success: t`${argument("objects")} no longer used as default`,
            failure: t`Could not stop using ${argument("objects")} as default`,
            icon: "star-off",
            permission: "write",
            isPredicted: false,
        }),
    }),
);
