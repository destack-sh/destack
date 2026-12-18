import { t } from "@destack/locale";
import { defineAction, PropertyType } from "@destack/object";

/** Add a property to a type's objects in the space, named after its type. */
export const addProperty = defineAction({
    name: "property.add",
    title: t.context("action")`Add property`,
    icon: "plus",
    category: t.context("title")`Properties`,
    input: { type: PropertyType },
});
