import { defineConsts } from "@destack/style";

/** The waits of loading indicators, the same for every view and kit part. */
export const loading = defineConsts({
    /** The wait before a loading indicator shows, so a short wait does not flash it. */
    delay: "300ms",
});
