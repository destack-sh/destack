import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { t } from "@destack/locale";
import { ShellLayout } from "../frame/layout.ts";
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
    apply: "immediate",
});

/** How a person arranged the regions of a page outside a shell, kept per device. */
export const shell = defineSetting({
    name: "shell",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Regions`,
    description: t`The sizes and folds of the regions around a page.`,
    schema: ShellLayout.schema,
    default: ShellLayout.of(),
    scope: "user",
    apply: "immediate",
});

/** The sections a person folded, by their type's key and field, kept per person. */
export const sections = defineSetting({
    name: "sections",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Sections`,
    description: t`The sections you folded in inspectors and property panels.`,
    schema: schema.array(schema.string()),
    default: [],
    scope: "user",
    apply: "immediate",
});
