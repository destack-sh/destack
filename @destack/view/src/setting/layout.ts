import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { t } from "@destack/locale";
import { ShellLayout } from "../frame/layout.ts";
import { memoryGroup } from "./group.ts";

/** The shares of each resizable layout a person arranged in each app, by the layout's key. */
export const layouts = defineSetting({
    name: "layouts",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Layouts`,
    description: t`Panels open at the widths you set.`,
    schema: schema.record(schema.string(), schema.array(schema.number().min(0).max(100))),
    default: {},
    scope: "user",
    overrides: ["installation"],
    place: "installation",
    apply: "immediate",
});

/** How a person arranged the regions of a page outside a shell, in each app. */
export const shell = defineSetting({
    name: "shell",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Regions`,
    description: t`Sidebars open at the sizes you set.`,
    schema: ShellLayout.schema,
    default: ShellLayout.of(),
    scope: "user",
    overrides: ["installation"],
    place: "installation",
    apply: "immediate",
});

/** The sections a person folded, by their type's key and field, kept per person. */
export const sections = defineSetting({
    name: "sections",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Sections`,
    description: t`Sections open as you left them.`,
    schema: schema.array(schema.string()),
    default: [],
    scope: "user",
    overrides: ["installation"],
    place: "installation",
    apply: "immediate",
});
