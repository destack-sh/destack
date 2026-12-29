import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Pick files to add to an object. */
export const addFiles = defineAction({
    name: "file.add",
    title: t.context("action")`Add file`,
    icon: "paperclip",
});
