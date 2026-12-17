import { schema } from "@destack/schema";

/** One card per object, showing its cover. */
export const ObjectGalleryDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("gallery"),
});
/** One card per object, showing its cover. */
export type ObjectGalleryDisplay = schema.Infer<typeof ObjectGalleryDisplay>;
