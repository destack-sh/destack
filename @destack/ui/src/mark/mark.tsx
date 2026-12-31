import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { planet } from "@destack/theme/planet";
import { createUniqueId, type JSX, Show } from "@destack/view";

/** The styles of the mark: a square the size of a line of large text by default. */
const styles = style.create({
    mark: {
        display: "block",
        flexShrink: 0,
        inlineSize: `calc(${size[1]} + ${space[1]})`,
        blockSize: `calc(${size[1]} + ${space[1]})`,
    },
    // fill the space a caller draws, as an app's tile does, inside its corners
    tile: {
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: "inherit",
        overflow: "hidden",
    },
    // draw the ring in deep space on a light ground, and in cream on a dark one
    ring: {
        color: `light-dark(${brand.space}, ${brand.cream})`,
    },
    // draw the ring in cream on the tile's deep space
    lit: {
        color: brand.cream,
    },
});

/** How the mark draws: its planet alone, or on its tile of deep space. */
export type MarkVariant = "planet" | "tile";

/** The properties of the mark. */
export interface MarkProperties {
    /** How the mark draws, its planet alone by default. */
    readonly variant?: MarkVariant;
    /** The styles a caller adds. */
    readonly xstyle?: style.Styles;
}

/** Render Destack's mark: its planet on the space a caller draws, or on its own tile. */
export function Mark(properties: MarkProperties): JSX.Element {
    // tell each mark's clips apart on a page with several
    const id = createUniqueId();
    const isTile = () => properties.variant === "tile";
    const drawing = () =>
        planet.draw({
            size: "small",
            place: isTile() ? "tile" : "alone",
            state: "whole",
            ring: "currentColor",
            globe: brand.signal,
            night: brand.shadow,
            id,
        });

    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            data-slot="mark"
            {...style.attrs(
                styles.mark,
                isTile() ? styles.lit : styles.ring,
                isTile() && styles.tile,
                properties.xstyle,
            )}
        >
            {/* Tile: deep space */}
            <Show when={isTile()}>
                <rect width="32" height="32" fill={brand.space} />
            </Show>

            {/* Planet: its ring in the text color */}
            <g innerHTML={drawing()} />
        </svg>
    );
}
