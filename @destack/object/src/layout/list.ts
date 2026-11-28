import { schema } from "@destack/schema";

/** One line per object: its title and the view's fields beside it, under its group's heading. */
export const ListLayout = schema.object({
    /** The kind. */
    kind: schema.literal("list"),
});
/** One line per object. */
export type ListLayout = schema.Infer<typeof ListLayout>;
