import { t } from "@destack/locale";
import { defineAction, field, property } from "@destack/object";

/** Add a property to the objects of a type in the space, by its name and type. */
export const addProperty = defineAction({
    name: "property.add",
    title: t.context("action")`Add property`,
    category: t.context("title")`Properties`,
    input: {
        name: property.fields.name,
        type: field
            .enum({
                string: { title: t.context("option")`Text` },
                number: { title: t.context("option")`Number` },
                boolean: { title: t.context("option")`Checkbox` },
                date: { title: t.context("option")`Date` },
            })
            .default("string")
            .labeled(t.context("label")`Type`),
    },
});
