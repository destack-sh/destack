import { testIdentity } from "@destack/object/test";
import { through } from "@destack/access";
import { space } from "@destack/account/object";
import { Subscription } from "../object/index.ts";
import { defineObject, definePackage, field, RICH_TEXT, tracked } from "@destack/object";
import { implementPackage } from "@destack/object/server";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { comment, presence, reaction } from "@destack/object";
import { shareable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** The articles application, whose articles carry comments, reactions and presence. */
export const ARTICLES = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-0000000000e2",
    name: "@example/articles",
    version: "2026.10.0",
});

/** Articles with comments, reactions and presence, shared with editors, commenters and viewers. */
export const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
        scope: space,
        fields: {
            /** The article title. */
            title: field.string(schema.string().min(1).max(200)),
            /** The article text. */
            body: field.text(RICH_TEXT),
            /** The number of comments on the article. */
            commentCount: field.rollup("count", "comments"),
            /** The number of reactions to the article. */
            reactionCount: field.rollup("count", "reactions"),
        },
        attachments: [
            comment.attach({ by: "comment" }),
            reaction.attach({ by: "comment" }),
            presence.attach({ by: "read" }),
        ],
        access: { permissions: { create: through("scope", "manage") } },
        traits: [shareable({}), tracked({ by: "read" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["title"] }),
        delete: method.delete({ permission: "manage" }),
    }),
    { package: ARTICLES },
);

/** The articles package's handle. */
export const articlesPackage = definePackage(
    { ...testIdentity, objects: [article] },
    { package: ARTICLES },
);

/** The articles package's server, subscribing each article's creator to it. */
export const articlesServer = implementPackage(articlesPackage, {
    objects: [
        article.implement({
            methods: {
                create: async (call, next) => {
                    // subscribe the creator to the article
                    const row = await next();
                    const host = call.reference();
                    await call.mutate(call.caller, [
                        Subscription.subscribe(host, call.caller.subject, "author"),
                    ]);

                    return row;
                },
            },
        }),
    ],
});
