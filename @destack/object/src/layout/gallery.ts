import { schema } from "@destack/schema";

/** One card per object, showing its cover. */
export const ObjectGalleryLayout = schema.object({
    /** The kind. */
    kind: schema.literal("gallery"),
});
/** One card per object, showing its cover. */
export type ObjectGalleryLayout = schema.Infer<typeof ObjectGalleryLayout>;
