import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { edges, plate } from "./plate.stylex.ts";

/** The styles of a plate. */
const styles = style.create({
    // fill the plate with a color
    filled: (solid: string, label: string) => ({
        [plate.ground]: solid,
        [plate.glyph]: label,
        [plate.ring]: edges.filled,
    }),
});

/** Fill a plate with a color, if any. */
export function plateFill(color: SwatchName | undefined): style.Styles {
    return color !== undefined && styles.filled(swatches[color].solid, swatches[color].label);
}
