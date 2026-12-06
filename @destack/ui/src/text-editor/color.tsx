import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { radius } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";

/** The styles of a color swatch. */
const styles = style.create({
    swatch: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        inlineSize: "1.25em",
        blockSize: "1.25em",
        borderRadius: radius[1],
        fontWeight: 600,
    },
    text: (value: string) => ({
        color: value,
    }),
    tint: (value: string) => ({
        backgroundColor: value,
    }),
});

/** The properties of a color swatch. */
export interface TextEditorSwatchProperties {
    /** The text color, undefined for the default. */
    readonly text: Hue | undefined;
    /** The background tint, undefined for none. */
    readonly tint: Hue | undefined;
}

/** Render a letter in a text color over a tint. */
export function TextEditorSwatch(properties: TextEditorSwatchProperties): JSX.Element {
    return (
        <span
            {...style.attrs(
                styles.swatch,
                styles.text(swatches[properties.text ?? "gray"].text),
                properties.tint !== undefined && styles.tint(swatches[properties.tint].tint),
            )}
        >
            A
        </span>
    );
}
