import * as style from "@destack/style";
import { color, space, stroke } from "@destack/theme/tokens.stylex";
import { nest } from "./nest.stylex.ts";

/** The indent of a nested row per level of depth, which the theme scales. */
export const INDENT = space[3];

/** The most of a row its indent takes, which leaves the title the larger part at any depth. */
const SHARE = 0.4;

/** The way a drag travels along a row to nest it a level, longer than a finger trembles. */
export const TRAVEL = space[4];

/** Write the indent of a depth, at most a share of the row's width. */
export function indentAt(depth: number, step: string = INDENT, width = "100%"): string {
    return `min(${String(depth)} * ${step}, ${String(SHARE)} * ${width})`;
}

/** The styles of nested rows: their indent by depth, and the lines of the rows they are under. */
export const indent = style.create({
    by: (gutter: string, depth: number) => ({
        paddingInlineStart: `calc(${gutter} + ${nest.inset} + ${indentAt(depth)})`,
    }),
    // draw a line below each parent's indicator
    guide: {
        position: "absolute",
        insetBlock: 0,
        backgroundImage: {
            default: `linear-gradient(to right, ${color.border} ${stroke.border}, transparent ${stroke.border})`,
            ":dir(rtl)": `linear-gradient(to left, ${color.border} ${stroke.border}, transparent ${stroke.border})`,
        },
        backgroundPosition: { default: "left", ":dir(rtl)": "right" },
        backgroundSize: `${INDENT} 100%`,
        pointerEvents: "none",
    },
    guideAt: (gutter: string, depth: number) => ({
        insetInlineStart: `calc(${gutter} + ${nest.inset} + ${INDENT} / 2)`,
        width: indentAt(depth),
    }),
});
