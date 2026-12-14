import { defineConsts } from "@destack/style";

/** The container conditions of a header, as StyleX keys. */
export const header = defineConsts({
    /**
     * A header too narrow for its actions' words, at 640 pixels.
     *
     * A title takes about 80 pixels, the shown view and the fold about 180.
     * Four labelled actions take about 380.
     */
    narrow: "@container header (max-width: 40rem)",
});
