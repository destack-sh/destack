import { Screen } from "@destack/object";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { memoryGroup } from "./group.ts";

/** The arrangement of each screen a person changed, by name. */
export const screenArrangements = defineSetting({
    name: "screen-arrangements",
    group: memoryGroup,
    isHidden: true,
    title: t.context("title")`Screens`,
    schema: schema.record(schema.string().min(1), Screen),
    default: {},
    merge: "key",
    scope: "user",
    overrides: ["space", "installation"],
    place: "installation",
    isUndoable: true,
    apply: "immediate",
});
