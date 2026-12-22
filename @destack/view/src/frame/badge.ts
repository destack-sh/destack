import { schema } from "@destack/schema";

/** The fields of a badge. */
const FrameBadgeFields = schema.object({
    /** How many things there are for the person, drawn as a dot for zero. */
    count: schema.number().int().min(0),
    /** Whether any of them is urgent. */
    isUrgent: schema.boolean(),
});
/** A badge on an app or one of its objects. */
export type FrameBadge = schema.Infer<typeof FrameBadgeFields>;

/** A badge on an app or one of its objects. */
export const FrameBadge = Object.assign(FrameBadgeFields, {
    /** Join the badges of several places, undefined without any. */
    join(badges: readonly (FrameBadge | undefined)[]): FrameBadge | undefined {
        const shown = badges.filter((badge) => badge !== undefined);

        return shown.length === 0
            ? undefined
            : {
                  count: shown.reduce((sum, { count }) => sum + count, 0),
                  isUrgent: shown.some(({ isUrgent }) => isUrgent),
              };
    },
});
