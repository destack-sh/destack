import { schema } from "@destack/schema";

/** One bar per object on a shared time axis, by the type's times. */
const timelineLayout = schema.object({
    /** The kind. */
    kind: schema.literal("timeline"),
});
/** One bar per object on a shared time axis, by the type's times. */
export type ObjectTimelineLayout = schema.Infer<typeof timelineLayout>;

/** One bar per object on a shared time axis, by the type's times. */
export const ObjectTimelineLayout = timelineLayout;
