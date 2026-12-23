import { none, principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presentable, RICH_TEXT } from "@destack/object";
import { schema } from "@destack/schema";
import { defineView } from "@destack/view/declare";

/** An article the space's editors post, which nobody changes afterwards. */
export const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
        scope: [principal.space],
        fields: {
            /** What the article is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
            /** What it says. */
            body: field.text(RICH_TEXT).labeled(t.context("label")`text`),
        },
        access: {
            permissions: {
                read: through("scope", "read"),
                create: through("scope", "write"),
                write: none(),
                manage: none(),
            },
            reserved: ["write", "manage"],
        },
        traits: [presentable({ icon: true })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A view of articles, whose scenarios render one article. */
export const articles = defineView({
    name: "articles",
    title: t.context("title")`Wiki`,
    objects: [article],
    component: () => import("./root.tsx"),
});
