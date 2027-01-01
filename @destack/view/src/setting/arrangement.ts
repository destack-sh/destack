import { LayoutArrangement } from "@destack/object";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { memoryGroup } from "./group.ts";

/** How a person arranges each layout they changed, by its type's key and its name. */
export const arrangements = defineSetting({
    name: "arrangements",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Arrangements`,
    schema: schema.record(schema.string(), LayoutArrangement),
    default: {},
    merge: "key",
    scope: "user",
    overrides: ["space", "installation"],
    place: "installation",
    isUndoable: true,
    apply: "immediate",
});
