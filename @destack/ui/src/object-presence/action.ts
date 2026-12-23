import { principal } from "@destack/access";
import { t } from "@destack/locale";
import { defineAction, field } from "@destack/object";

/** Show what a person on the object sees, as they move over it, or stop. */
export const followPerson = defineAction({
    name: "presence.follow",
    title: t.context("action")`Follow`,
    icon: "eye",
    category: t.context("title")`View`,
    input: { person: field.reference(principal.user).labeled(t.context("label")`person`) },
});
