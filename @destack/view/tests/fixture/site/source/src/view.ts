import { defineScreen, defineView } from "@destack/view/declare";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";

/** A static site of two pages and a not-found page, with a sitemap. */
export const site = defineView({
    name: "site",
    title: t`Site`,
    screens: [
        defineScreen("/", { component: () => import("./page/home.tsx") }),
        defineScreen("/about", { component: () => import("./page/about.tsx") }),
        defineScreen("/*path", {
            parameters: { path: schema.string() },
            component: () => import("./page/missing.tsx"),
        }),
    ],
    component: () => import("./site.tsx"),
    render: { mode: "static", origin: "https://example.test", pages: () => import("./pages.ts") },
});
