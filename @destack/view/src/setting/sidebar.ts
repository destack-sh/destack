import { t } from "@destack/locale";
import { DeclarationKey } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { memoryGroup } from "./group.ts";

/** How a person orders a view's sidebar entries, which they hide and which groups they collapse. */
export const Sidebar = schema.object({
    /** The names of the entries in the person's order, the rest after them as declared. */
    order: schema.array(schema.string()),
    /** The names of the entries the person hides. */
    hidden: schema.array(schema.string()),
    /** The names of the titled groups the person collapses. */
    collapsed: schema.array(schema.string()),
});

/** A person's sidebar of a view. */
export type Sidebar = schema.Infer<typeof Sidebar>;

/** How a person orders and hides the sidebar entries of each view they changed, by its key. */
export const sidebars = defineSetting({
    name: "sidebars",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Sidebars`,
    schema: schema.record(DeclarationKey, Sidebar),
    default: {},
    merge: "key",
    scope: "user",
    overrides: ["installation"],
    place: "installation",
    apply: "immediate",
});
