import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { Icon } from "@destack/ui/icon";
import { palette } from "../../palette.stylex";

/** Draw a Destack app as an app icon: its icon in white on the sky. */
export function Tile(properties: { icon: IconName }) {
    return (
        <span {...style.attrs(styles.tile)}>
            <Icon icon={properties.icon} size={14} xstyle={styles.glyph} />
        </span>
    );
}

/** The tile styles. */
const styles = style.create({
    tile: {
        alignItems: "center",
        backgroundImage: palette.skyField,
        borderRadius: "0.3125rem",
        boxShadow: `inset 0 1px 0 color-mix(in srgb, ${palette.cream} 14%, transparent), inset 0 0 0 0.5px color-mix(in srgb, ${palette.cream} 10%, transparent), 0 1px 2px color-mix(in srgb, ${palette.ink} 25%, transparent)`,
        display: "inline-flex",
        flexShrink: 0,
        height: "1.25rem",
        justifyContent: "center",
        width: "1.25rem",
    },
    glyph: {
        color: palette.tileGlyph,
    },
});
