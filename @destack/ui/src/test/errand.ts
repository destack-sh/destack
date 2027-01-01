import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Layout, link, orderable, presentable } from "@destack/object";
import { defineRoute, defineView } from "@destack/view/declare";

/** An errand that a person orders within a status. */
export const errand = defineObject(
    {
        name: "errand",
        plural: "errands",
        icon: "box",
        title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
        scope: [principal.space],
        fields: {
            /** What to do. */
            title: field.string().labeled(t.context("label")`title`),
            /** How far the errand is. */
            status: field
                .state({
                    initial: "open",
                    final: ["done"],
                    states: {
                        open: { title: t.context("option")`Open` },
                        done: { title: t.context("option")`Done` },
                    },
                    moves: "any",
                    transitions: { finish: { from: ["open"], to: "done", permission: "write" } },
                })
                .labeled(t.context("label")`status`),
        },
        attachments: [link.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            orderable({ within: ["status"], move: "write" }),
            presentable({
                layouts: [
                    Layout.of({
                        name: "board",
                        title: t.context("title")`Board`,
                        groupBy: ["status"],
                        display: { kind: "board" },
                        fields: [],
                    }),
                    Layout.of({
                        name: "table",
                        title: t.context("title")`Table`,
                        display: { kind: "table" },
                        fields: ["status"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New errand` }),
        update: method.update(),
    }),
);

/** The route of the errands. */
export const errandRoute = defineRoute("/", {
    collection: errand,
    component: () => import("./errands.tsx"),
});

/** The errands' view. */
export const errands = defineView({
    name: "errands",
    title: t.context("title")`Errands`,
    objects: [errand, link],
    routes: [errandRoute],
    component: () => import("./errand-root.tsx"),
});
