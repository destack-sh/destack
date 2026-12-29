import { schema } from "@destack/schema";

/** How many objects, files, rows or repositories a change affects. */
export const ChangeCount = schema.object({
    /** Those it adds or brings back. */
    added: schema.number().int().min(0),
    /** Those it changes. */
    changed: schema.number().int().min(0),
    /** Those it deletes. */
    deleted: schema.number().int().min(0),
});
/** How many objects, files, rows or repositories a change affects. */
export type ChangeCount = schema.Infer<typeof ChangeCount>;
