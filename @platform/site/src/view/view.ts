import { defineRoute, defineView } from "@destack/view/declare";
import { schema } from "@destack/schema";
import { origin } from "./content/site.ts";
import { t } from "@destack/locale";
import { palette } from "@destack/view/declare";

/** The website: every page prerendered as HTML, its interactive parts hydrating as islands. */
export const site = defineView({
    name: "site",
    title: t.context("title")`Site`,
    state: schema.object({
        /** The publication year a directory lists, every year when null. */
        year: schema.int().nullable().default(null),
    }),
    routes: [
        defineRoute("/", {
            title: t.context("title")`Destack`,
            component: () => import("./page/front.tsx"),
        }),
        defineRoute("/pricing", {
            title: t.context("title")`Pricing`,
            component: () => import("./islands/pricing.tsx"),
        }),
        defineRoute("/blog", {
            title: t.context("title")`Blog`,
            component: () => import("./page/blog.tsx"),
        }),
        defineRoute("/blog/:slug", {
            title: t.context("title")`Blog`,
            parameters: { slug: schema.string() },
            component: () => import("./page/post.tsx"),
        }),
        defineRoute("/docs/*path", {
            title: t.context("title")`Docs`,
            parameters: { path: schema.string() },
            component: () => import("./page/document.tsx"),
        }),
        defineRoute("/legal/:slug", {
            title: t.context("title")`Legal`,
            parameters: { slug: schema.string() },
            component: () => import("./page/policy.tsx"),
        }),
        defineRoute("/*path", {
            title: t.context("title")`Not found`,
            parameters: { path: schema.string() },
            component: () => import("./page/missing.tsx"),
        }),
    ],
    keybindings: [
        { action: palette, key: "mod+k" },
        { action: palette, key: "/" },
    ],
    component: () => import("./app.tsx"),
    render: {
        mode: "static",
        origin,
        document: () => import("./document.tsx"),
        pages: () => import("./pages.ts"),
    },
});
