import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { notebooks } from "./view/view.ts";

/** The handle stacks import to install the notes app. */
export default definePackage({
    title: t`Notes`,
    description: t`Keep notebooks.`,
    icon: "notebook",
    color: "gray",
    views: [notebooks],
});
