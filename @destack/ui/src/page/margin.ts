import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { pane } from "../shell/bands.stylex.ts";
import { bleed } from "./bleed.stylex.ts";

/** The room above and below a page's column, by the width of the pane around. */
export const blockMargin = style.create({
    pane: {
        [bleed.block]: {
            default: space[5],
            [pane.medium]: space[6],
            [pane.wide]: space[8],
        },
    },
});
