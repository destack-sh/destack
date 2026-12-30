import { defineRoute, defineView, palette } from "@destack/view/declare";
import { schema } from "@destack/schema";
import { origin } from "./content/site.ts";
import { t } from "@destack/locale";

/** The website: every page prerendered as HTML, its interactive parts hydrating as islands. */
export const site = defineView({
    name: "site",
    title: t.context("title")`Site`,
    routes: [
        defineRoute("/", {
            title: t.context("title")`Destack`,
            component: () => import("./page/front.tsx"),
        }),
        defineRoute("/blog/:slug", {
            title: t.context("title")`Blog`,
            parameters: { slug: schema.string() },
            component: () => import("./page/post.tsx"),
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
