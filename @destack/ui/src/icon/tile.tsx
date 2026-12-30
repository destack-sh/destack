import type { Icon } from "@destack/object";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { color, stroke } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { icons, weights } from "./icons.stylex.ts";
import { edges, tile } from "./tile.stylex.ts";

/** The styles of an icon's tile. */
const styles = style.create({
    // center the icon on a muted square
    tile: {
        display: "grid",
        placeItems: "center",
        [tile.ground]: color.muted,
        [tile.glyph]: "currentcolor",
        [tile.ring]: "transparent",
        backgroundColor: tile.ground,
        color: tile.glyph,
        boxShadow: `inset 0 0 0 ${stroke.border} ${tile.ring}`,
    },
    // fill the square with a color
    filled: (solid: string, label: string, seed: string) => ({
        [tile.ground]: solid,
        [tile.glyph]: label,
        [tile.hue]: seed,
        [tile.ring]: edges.filled,
    }),
    // thicken an icon on a color
    heavier: {
        [icons.weight]: weights.tile,
    },
    // show a logo on white in both themes, as brands draw theirs
    logo: {
        [tile.ground]: "white",
        [tile.glyph]: "black",
        [tile.ring]: edges.filled,
    },
    brand: (fill: string) => ({
        [tile.glyph]: fill,
    }),
});

/** The properties of an icon's tile, the native element's attributes included. */
export type IconTileProperties = Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "color"> &
    ElementProperties & {
        /** The hue that fills the tile, such as its app's, else none. */
        readonly color?: SwatchName | undefined;
        /** The icon, whose logo takes the place of the hue. */
        readonly icon?: Icon | undefined;
    };

/** Render an icon on a square, filled with its hue or white for a logo. */
export function IconTile(properties: IconTileProperties): JSX.Element {
    // load the color of a logo, and show it in black until then
    const [brand, setBrand] = createSignal<string>();
    const logo = () => logoOf(properties.icon);
    createEffect(logo, (name) => {
        // start without the color of the last logo
        let isCurrent = true;
        setBrand(undefined);

        // find the color by the name
        if (name !== undefined) {
            import("@destack/icon/logo")
                .then(({ LOGO_COLORS }) => {
                    const found = Object.entries(LOGO_COLORS).find(([each]) => each === name);
                    if (isCurrent) {
                        setBrand(found?.[1]);
                    }
                })
                .catch(reportError);
        }

        return () => {
            isCurrent = false;
        };
    });

    // fill it with the hue, else show the logo in its official color
    const filled = (): style.Styles => {
        const fill = brand();

        return logo() === undefined
            ? [tileFill(properties.color), properties.color !== undefined && styles.heavier]
            : [styles.logo, fill !== undefined && styles.brand(fill)];
    };

    return renderElement("span", "icon-tile", omit(properties, "color", "icon"), () => [
        styles.tile,
        filled(),
    ]);
}

/** Fill a tile with a color, if any. */
export function tileFill(hue: SwatchName | undefined): style.Styles {
    // take no color without a hue
    if (hue === undefined) {
        return undefined;
    }
    const { solid, label, seed } = swatches[hue];

    return styles.filled(solid, label, seed);
}

/** The warm ink on a bright tile, the same in both modes. */
export const TILE_INK = "#262321";

/** Lighten a hue to the bright fill behind an emblem or a space's initials, which ink reads on. */
export function brightFill(hue: string): string {
    return `color-mix(in oklab, ${hue} 88%, white)`;
}

/** Read the name of a logo, absent for any other icon. */
function logoOf(icon: Icon | undefined): string | undefined {
    const name = icon !== undefined && "icon" in icon ? icon.icon : undefined;

    return typeof name === "string" && name.startsWith("logo/") ? name : undefined;
}
