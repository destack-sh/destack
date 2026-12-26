import { t } from "@destack/locale";
import { defineView } from "@destack/view/declare";

/** The page opened at the root: a heading. */
export const start = defineView({
    name: "start",
    title: t.context("title")`Start`,
    categories: ["main"],
    audience: "person",
    component: () => import("./app.tsx"),
});

/** A page the build renders. */
export const about = defineView({
    name: "about",
    title: t.context("title")`About`,
    audience: "anyone",
    component: () => import("./about.tsx"),
    render: {
        mode: "static",
        origin: "https://hello.example",
        pages: () => import("./pages.ts"),
    },
});
