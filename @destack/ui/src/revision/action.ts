import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { items } from "../action/index.ts";

/** Take the changes back. */
export const revertRevisions = defineAction({
    name: "revision.revert",
    title: t.context("action")`Undo`,
    icon: "undo-2",
    category: t.context("title")`History`,
    input: { items },
});
