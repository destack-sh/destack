import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { page, site } from "./view/view.ts";

/** The package Example shows its pages from. */
export default definePackage({
    title: t`Viewer`,
    description: t`Show a page of Example's.`,
    icon: "eye",
    color: "gray",
    views: [page, site],
});
