import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { radius } from "@destack/theme/tokens.stylex";
import { Emblem } from "@destack/ui/emblem";

/** Draw a Destack app as its emblem on a tile in its color. */
export function Tile(properties: { icon: IconName; color: SwatchName }) {
    return (
        <span {...style.attrs(styles.tile)}>
            <Emblem icon={properties.icon} color={properties.color} />
        </span>
    );
}

/** The tile styles. */
const styles = style.create({
    tile: {
        blockSize: "1.75rem",
        borderRadius: radius[3],
        display: "inline-flex",
        flexShrink: 0,
        inlineSize: "1.75rem",
    },
});
