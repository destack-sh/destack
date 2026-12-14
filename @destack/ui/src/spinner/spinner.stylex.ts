import { defineConsts } from "@destack/style";

/** The timing of a spinner, as StyleX constants. */
export const spinner = defineConsts({
    /**
     * How long work runs before a spinner shows, at 300 ms.
     *
     * Work done within about 300 ms reads as one step, so an earlier spinner only flickers.
     */
    delay: "300ms",
});
