import { ObjectViewArrangement } from "@destack/object";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { layoutGroup } from "./group.ts";

/** How a person arranges each view they changed, by its type's key and its name. */
export const objectViews = defineSetting({
    name: "objectViews",
    group: layoutGroup,
    isHidden: true,
    title: t.context("title")`Views`,
    schema: schema.record(schema.string(), ObjectViewArrangement),
    default: {},
    merge: "key",
    scope: "user",
    overrides: ["space", "installation", "device"],
    apply: "immediate",
});
