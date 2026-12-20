import { defineConsts } from "@destack/style";

/** The colors that follow the surface content sits on, which each surface sets. */
export const surfaces = defineConsts({
    /** The color under content, which rings and gaps draw in to cut a mark from its neighbour. */
    ground: "var(--destack-surface-ground)",
});
