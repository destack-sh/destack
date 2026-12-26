import type { Icon } from "@destack/object";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { createSignal, createEffect } from "@destack/view";
import { icons, weights } from "../icon/icons.stylex.ts";
import { edges, plate } from "./plate.stylex.ts";

/** The styles of a plate. */
const styles = style.create({
    // fill the plate with a color
    filled: (solid: string, label: string) => ({
        [plate.ground]: solid,
        [plate.glyph]: label,
        [plate.ring]: edges.filled,
    }),
    // thicken a glyph on a color
    heavier: {
        [icons.weight]: weights.tile,
    },
    // show a logo on white in both themes, as brands draw theirs
    logo: {
        [plate.ground]: "white",
        [plate.glyph]: "black",
        [plate.ring]: edges.filled,
    },
    brand: (fill: string) => ({
        [plate.glyph]: fill,
    }),
});

/** What a plate shows. */
export interface PlateProperties {
    /** The hue the plate fills with, such as its app's, else none. */
    readonly color?: SwatchName | undefined;
    /** The icon on the plate, whose logo takes the place of the hue. */
    readonly icon?: Icon | undefined;
}

/** Fill a plate with a color, if any. */
export function plateFill(color: SwatchName | undefined): style.Styles {
    return color !== undefined && styles.filled(swatches[color].solid, swatches[color].label);
}

/** Fill a plate with the hue of its icon, or show a logo in its official color on white. */
export function usePlate(properties: PlateProperties): () => style.Styles {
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

    return () => {
        const fill = brand();

        return logo() === undefined
            ? [plateFill(properties.color), properties.color !== undefined && styles.heavier]
            : [styles.logo, fill !== undefined && styles.brand(fill)];
    };
}

/** Read the name of a logo, absent for any other icon. */
function logoOf(icon: Icon | undefined): string | undefined {
    const name = icon !== undefined && "icon" in icon ? icon.icon : undefined;

    return typeof name === "string" && name.startsWith("logo/") ? name : undefined;
}
