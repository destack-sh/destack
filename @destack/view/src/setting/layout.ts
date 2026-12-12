import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { t } from "@destack/locale";
import { layoutGroup } from "./group.ts";

/** The shares of each resizable layout a person arranged, by the layout's key, kept per device. */
export const layouts = defineSetting({
    name: "layouts",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Layouts`,
    description: t`The widths you dragged panels and side panels to.`,
    schema: schema.record(schema.string(), schema.array(schema.number().min(0).max(100))),
    default: {},
    scope: "user",
    overrides: ["device"],
    apply: "immediate",
});

/** Whether the page's sidebar is open and the width a person dragged it to, kept per device. */
export const sidebar = defineSetting({
    name: "sidebar",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Sidebar`,
    description: t`Whether the sidebar stays open, and its width.`,
    schema: schema.object({
        /** Whether the sidebar is open on wide screens. */
        isOpen: schema.boolean(),
        /** The width in pixels a person dragged it to, none for the theme's. */
        width: schema.number().positive().nullable(),
    }),
    default: { isOpen: true, width: null },
    scope: "user",
    overrides: ["device"],
    apply: "immediate",
});

/** Whether the page's inspector is open and the width a person dragged it to, kept per device. */
export const inspector = defineSetting({
    name: "inspector",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Inspector`,
    description: t`Whether the inspector stays open, and its width.`,
    schema: sidebar.definition.schema,
    default: { isOpen: true, width: null },
    scope: "user",
    overrides: ["device"],
    apply: "immediate",
});
