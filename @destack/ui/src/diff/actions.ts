import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Go to the next change of a diff. */
export const nextChange = defineAction({
    name: "change.next",
    title: t.context("action")`Next change`,
    icon: "chevron-down",
    category: t.context("title")`Navigation`,
    keybinding: "j",
});

/** Go to the previous change of a diff. */
export const previousChange = defineAction({
    name: "change.previous",
    title: t.context("action")`Previous change`,
    icon: "chevron-up",
    category: t.context("title")`Navigation`,
    keybinding: "k",
});

/** Accept a change of a diff. */
export const acceptChange = defineAction({
    name: "change.accept",
    title: t.context("action")`Accept`,
    icon: "check",
    category: t.context("title")`Edit`,
    keybinding: "y",
});

/** Reject a change of a diff. */
export const rejectChange = defineAction({
    name: "change.reject",
    title: t.context("action")`Reject`,
    icon: "x",
    category: t.context("title")`Edit`,
    keybinding: "n",
});

/** Comment on the selected lines of a diff, or on the change a person is at. */
export const commentChange = defineAction({
    name: "change.comment",
    title: t.context("action")`Comment`,
    icon: "message-square",
    category: t.context("title")`Edit`,
    keybinding: "c",
});
