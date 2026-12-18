import { t } from "@destack/locale";
import { defineAction, field, property, PropertyKind } from "@destack/object";

/** Add a property to the objects of a type in the space, by its name and kind. */
export const addProperty = defineAction({
    name: "property.add",
    title: t.context("action")`Add property`,
    icon: "plus",
    category: t.context("title")`Properties`,
    input: {
        name: property.fields.name,
        type: PropertyKind,
    },
});

/** Add an option to a select property of a type in the space, by its title. */
export const addOption = defineAction({
    name: "property.addOption",
    title: t.context("action")`Add option`,
    icon: "plus",
    category: t.context("title")`Properties`,
    input: {
        key: property.fields.key,
        title: field.string().labeled(t.context("label")`title`),
    },
});
