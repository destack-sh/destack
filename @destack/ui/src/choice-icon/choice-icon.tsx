import { swatches } from "@destack/theme/swatch";
import * as style from "@destack/style";
import { icon, radius } from "@destack/theme/tokens.stylex";
import { type Choice, PresentableField } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { createMemo, type JSX, ObjectLookupContext, Show, useContext } from "@destack/view";
import { Glyph, GlyphValue } from "../glyph/index.ts";
import { icons } from "../icon/icons.stylex.ts";

/** The styles of a choice's icon and of its color. */
const styles = style.create({
    // take the size its container sets, else the size of the text around it, as icons do
    glyph: {
        width: "1em",
        height: "1em",
        fontSize: icons.size,
    },
    hue: (fill: string) => ({
        color: fill,
    }),
    // fill an icon's square, so a dot lines up with icons beside it
    slot: {
        display: "inline-grid",
        placeItems: "center",
        flexShrink: 0,
        width: "1em",
        height: "1em",
        fontSize: icons.size,
    },
    dot: (fill: string) => ({
        width: icon.dot,
        height: icon.dot,
        borderRadius: radius.full,
        backgroundColor: fill,
        forcedColorAdjust: "none",
    }),
});

/** Render a choice's icon, else its color as a dot, nothing without either. */
export function ChoiceIcon(properties: {
    /** The choice. */
    readonly choice: Choice;
}): JSX.Element {
    // follow the choice, showing an image icon from the object it is on
    const lookup = useContext(ObjectLookupContext);
    const hue = () => properties.choice.color;
    const glyph = createMemo(
        (): GlyphValue | undefined => {
            const chosen = properties.choice.icon;
            const value = properties.choice.value;

            // show a chosen icon as it is
            if (chosen === undefined || !("file" in chosen)) {
                return chosen;
            }
            // show a stored image from the object it is on
            else if (lookup !== null) {
                return {
                    source: lookup.address(ObjectReference.parse(value), PresentableField.icon),
                };
            }
            // refuse a stored image outside a mounted view
            else {
                throw new TypeError("a choice's stored image needs a mounted view");
            }
        },
        { equals: (one, other) => GlyphValue.isSame(one, other) },
    );
    const tint = () => {
        const own = hue();

        return own === undefined ? undefined : swatches[own].mark;
    };

    return (
        <Show
            when={glyph()}
            fallback={
                <Show when={tint()}>
                    {(fill) => (
                        <span aria-hidden="true" {...style.attrs(styles.slot)}>
                            <span {...style.attrs(styles.dot(fill()))} />
                        </span>
                    )}
                </Show>
            }
        >
            {(shown) => (
                <Glyph
                    glyph={shown()}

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
