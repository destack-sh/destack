import { t } from "@destack/locale";
import { defineView } from "@destack/view/declare";

/** The page opened at the root: a heading. */
export const page = defineView({
    name: "page",
    title: t`Page`,
    categories: ["main"],
    audience: "anyone",
    component: () => import("./page.tsx"),
});
