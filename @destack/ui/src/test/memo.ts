import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, presentable } from "@destack/object";
import { note } from "./wiki.ts";

/** A remark on a note, whose title only its writers read. */
export const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: {
            /** What the memo says. */
            title: field
                .string()
                .guard({ read: "write" })
                .labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: note, add: "write" }), presentable({})],
    },
    (method) => ({ create: method.create({ title: t.context("action")`New memo` }) }),
);

/** A marker on a note, whose icon, color and cover only its writers read. */
export const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
        scope: [principal.space],
        fields: {
            /** What the sticker says. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
            guard: { read: "write", except: ["title", "parent"] },
        },
        traits: [
            nested({ in: note, add: "write" }),
            presentable({
                icon: true,
                color: true,
                cover: { limits: { accept: ["image/*"], size: 1_000_000 } },
            }),
        ],
    },
    (method) => ({ create: method.create({ title: t.context("action")`New sticker` }) }),
);

/** A check of a note, whose color tells a result only its writers read. */
export const check = defineObject(
    {
        name: "check",
        plural: "checks",
        title: t`${plural(argument("count"), { one: "check", other: "checks" })}`,
        scope: [principal.space],
        fields: {
            /** What is checked. */
            title: field.string().labeled(t.context("label")`title`),
            /** Whether the note failed the check. */
            isFailed: field
                .boolean()
                .guard({ read: "write" })
                .labeled(t.context("label")`failed`),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: note, add: "write" }),
            presentable({ color: [{ where: { isFailed: true }, swatch: "red" }] }),
        ],
    },
    (method) => ({ create: method.create({ title: t.context("action")`New check` }) }),
);
