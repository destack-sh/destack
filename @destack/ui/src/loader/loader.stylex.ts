import { defineConsts } from "@destack/style";

/** The timing of loading states. */
export const loading = defineConsts({
    /** The wait before a loading state shows, as work within 300 ms needs no indicator. */
    delay: "300ms",
});
