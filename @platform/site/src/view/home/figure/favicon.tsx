import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { Icon } from "@destack/ui/icon";

/** The lightest a mark's tint gets on dark fields, an OKLCH lightness for the night water. */
const DARK_LIGHTNESS = 0.8;

/** Draw a brand's mark in its colour, lifted on dark fields. */
export function Favicon(properties: { icon: IconName; tint: string; size?: number }) {
    // lift the tint to a readable lightness on dark fields
    const lifted = `oklch(from ${properties.tint} max(l, ${String(DARK_LIGHTNESS)}) c h)`;
    const tint = `light-dark(${properties.tint}, ${lifted})`;

    return (
        <Icon icon={properties.icon} size={properties.size ?? 14} xstyle={styles.tinted(tint)} />
    );
}

/** The favicon styles. */
const styles = style.create({
    tinted: (color: string) => ({ color }),
});
