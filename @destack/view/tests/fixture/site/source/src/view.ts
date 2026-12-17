import { defineRoute, defineView } from "@destack/view/declare";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";

/** A static site of two pages and a not-found page, with a sitemap. */
export const site = defineView({
    name: "site",
    title: t`Site`,
    routes: [
        defineRoute("/", {
            title: t.context("title")`Home`,
            component: () => import("./page/home.tsx"),
        }),
        defineRoute("/about", {
            title: t.context("title")`About`,
            component: () => import("./page/about.tsx"),
        }),
        defineRoute("/*path", {
            title: t.context("title")`Not found`,
            parameters: { path: schema.string() },
            component: () => import("./page/missing.tsx"),
        }),
    ],
    component: () => import("./site.tsx"),
    render: { mode: "static", origin: "https://example.test", pages: () => import("./pages.ts") },
});
