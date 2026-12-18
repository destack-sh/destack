import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { site } from "./view/view.ts";

/** The handle clients import to address this package. */
export default definePackage({
    title: t.context("title")`Destack`,
    description: t`Read about Destack on its website, documentation and blog at destack.sh.`,
    icon: "app/site",
    color: "orange",
    views: [site],
});
