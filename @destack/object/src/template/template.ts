import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { presentable, searchable } from "../trait/index.ts";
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
                .labeled(t.context("label")`Title`),
            /** The type of the objects it creates. */
            of: field.type().immutable(),
            /** The object each use copies, which belongs to the template. */
            root: field.reference().immutable(),
            /** The fields each use computes, as an input with variables. */
            values: field.json(schema.record(schema.string(), schema.json())),
            /** Whether creations of its type copy it unless they pick another. */
            isDefault: field.boolean().default(false),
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
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({ icon: true }), searchable({ text: ["title"], sort: ["title"] })],
    },
    (method) => ({
        create: method.create({
            visibility: "installation",
            fields: ["title", "root", "values"],
        }),
        update: method.update({ fields: ["title", "values"] }),
        delete: method.delete(),
        setDefault: method
            .mutation({
                title: t.context("action")`Use as default`,
                permission: "write",
                isPredicted: false,
            })
            .handle(async (call) => {
                // clear the default of its type, then make the template its default
                const current = await call.read(template.table).findFirst({
                    where: { scope: call.scope, of: call.target.of, isDefault: true },
                });
                if (current !== undefined && current.id !== call.target.id) {
                    await call.at(current).update({ isDefault: false });
                }

                return await call.update({ isDefault: true });
            }),
        clearDefault: method
            .mutation({
                title: t.context("action")`Stop using as default`,
                permission: "write",
                isPredicted: false,
            })
            .handle(async (call) => await call.update({ isDefault: false })),
    }),
).implement({
    methods: {
        create: async (context, next) => {
            // take the type from the root, which the template creates objects of
            const { packageId, type } = context.input.root;

            return await next(
                context.with({ input: { ...context.input, of: { packageId, type } } }),
            );
        },
    },
});
