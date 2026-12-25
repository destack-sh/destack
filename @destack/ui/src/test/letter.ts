import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type FindResult, Layout, presentable } from "@destack/object";
import { person } from "./person.ts";

/** A letter a space received. */
export const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        icon: "mail",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: [principal.space],
        fields: {
            /** What the letter is about. */
            title: field.string().labeled(t.context("label")`title`),
            /** Who wrote the letter. */
            author: field.reference(person).labeled(t.context("label")`author`),
            /** How the letter begins. */
            excerpt: field.string().labeled(t.context("label")`excerpt`),
            /** What the letter is filed under. */
            topic: field
                .string()
                .optional()
                .labeled(t.context("label")`topic`),
            /** Whether somebody read the letter. */
            isRead: field
                .boolean()
                .default(true)
                .labeled(t.context("label")`read`),
            /** When the letter came. */
            receivedAt: field.time().labeled(t.context("label")`received`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({
                byline: "author",
                subtitle: "excerpt",
                unread: { isRead: false },
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`All letters`,
                        icon: "mail",
                        orderBy: { receivedAt: "desc" },
                        groupBy: [{ field: "receivedAt", by: "relative" }],
                        display: { kind: "list" },
                        fields: ["author", "excerpt", "topic", "receivedAt"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A letter as a read gives it. */
export type Letter = FindResult<typeof letter, typeof letter>;
