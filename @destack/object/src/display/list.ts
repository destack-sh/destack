import { schema } from "@destack/schema";

/** One line per object: its title and the view's fields beside it, under its group's heading. */
export const ObjectListDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("list"),
});
/** One line per object. */
export type ObjectListDisplay = schema.Infer<typeof ObjectListDisplay>;
