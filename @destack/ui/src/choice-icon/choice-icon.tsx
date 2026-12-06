import { swatches } from "@destack/theme/swatch";
import * as style from "@destack/style";
import { radius, space } from "@destack/theme/tokens.stylex";
import { type Choice, PresentableField } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { createMemo, type JSX, ObjectLookupContext, Show, useContext } from "@destack/view";
import type { IconWeight } from "@destack/icon";
import { Glyph, type GlyphValue } from "../glyph/index.ts";

/** The styles of a choice's icon and of its color. */
const styles = style.create({
    // fill the box of an icon in the text around it, so choices line up with other icons
    glyph: {
        width: "1em",
        height: "1em",
        fontSize: "1em",
    },
    hue: (fill: string) => ({
        color: fill,
    }),
    dot: (fill: string) => ({
        width: space[2],
        height: space[2],
        borderRadius: radius.full,
        backgroundColor: fill,
        forcedColorAdjust: "none",
    }),
});

/** Render a choice's icon, else its color as a dot, nothing without either. */
export function ChoiceIcon(properties: {
    /** The choice. */
    readonly choice: Choice;
    /** How heavy an icon's strokes are, or whether it is filled, the icon's default when absent. */
    readonly weight?: IconWeight | undefined;
}): JSX.Element {
    // follow the choice, showing an image icon from the object it is on
    const lookup = useContext(ObjectLookupContext);
    const hue = () => properties.choice.color;
    const glyph = createMemo((): GlyphValue | undefined => {
        const { icon, value } = properties.choice;

        // show a chosen icon as it is
        if (icon === undefined || !("file" in icon)) {
            return icon;
        }
        // show a stored image from the object it is on
        else if (lookup !== null) {
            return { source: lookup.address(ObjectReference.parse(value), PresentableField.icon) };
        }
        // refuse a stored image outside a mounted view
        else {
            throw new TypeError("a choice's stored image needs a mounted view");
        }
    });
    const tint = () => {
        const own = hue();

        return own === undefined ? undefined : swatches[own].mark;
    };

    return (
        <Show
            when={glyph()}
            fallback={
                <Show when={tint()}>
                    {(fill) => <span aria-hidden="true" {...style.attrs(styles.dot(fill()))} />}
                </Show>
            }
        >
            {(shown) => (
                <Glyph
                    glyph={shown()}
                    weight={properties.weight}
                    xstyle={[styles.glyph, colorOf(tint())]}
                />
            )}
        </Show>
    );
}

/** Color an icon, as the text around it without a color. */
function colorOf(fill: string | undefined): style.Styles {
    return fill !== undefined && styles.hue(fill);
}
