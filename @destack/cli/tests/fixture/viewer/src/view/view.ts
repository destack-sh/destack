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

/** A static page about the viewer. */
export const site = defineView({
    name: "site",
    title: t`Site`,
    audience: "anyone",
    component: () => import("./site.tsx"),
    render: { mode: "static", origin: "https://viewer.example", pages: () => import("./pages.ts") },
});
