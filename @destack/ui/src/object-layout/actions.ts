import { t } from "@destack/locale";
import { defineAction, field } from "@destack/object";

/** Save the layout as the person sees it under a title, for everyone in the space. */
export const saveLayout = defineAction({
    name: "layout.save",
    title: t.context("action")`Save as new layout`,
    icon: "bookmark",
    category: t.context("title")`View`,
    input: {
        title: field.string().labeled(t.context("label")`title`),
    },
});
