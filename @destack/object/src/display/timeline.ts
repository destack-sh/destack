import { schema } from "@destack/schema";

/** One bar per object on a shared time axis, by the type's times. */
const timelineDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("timeline"),
});
/** One bar per object on a shared time axis, by the type's times. */
export type ObjectTimelineDisplay = schema.Infer<typeof timelineDisplay>;

/** One bar per object on a shared time axis, by the type's times. */
export const ObjectTimelineDisplay = timelineDisplay;
