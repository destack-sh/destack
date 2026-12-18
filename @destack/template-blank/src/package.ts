import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { start } from "./view/view.ts";

/** The handle stacks import to install this package. */
export default definePackage({
    title: t.context("title")`Template`,
    description: t`Show an empty page with Destack's mark.`,
    icon: "app/template",
    color: "gray",
    views: [start],
});
