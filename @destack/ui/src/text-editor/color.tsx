import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import type { IconName } from "@destack/icon";
import { swatches } from "@destack/theme/swatch";
import { radius } from "@destack/theme/tokens.stylex";
import { type JSX, Show } from "@destack/view";
import { Icon } from "../icon/index.ts";

/** The styles of a color swatch. */
const styles = style.create({
    swatch: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        inlineSize: "1.5em",
        blockSize: "1.5em",
        borderRadius: radius[1],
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
    /** The icon of what it colors, such as the text or its background, if any. */
    readonly icon: IconName | undefined;
    /** The text color, undefined for the default. */
    readonly text: Hue | undefined;
    /** The background tint, undefined for none. */
    readonly tint: Hue | undefined;
}

/** Render an icon in a text color over a tint. */
export function TextEditorSwatch(properties: TextEditorSwatchProperties): JSX.Element {
    return (
        <span
            {...style.attrs(
                styles.swatch,
                properties.text !== undefined && styles.text(swatches[properties.text].text),
                properties.tint !== undefined && styles.tint(swatches[properties.tint].tint),
            )}
        >
            <Show when={properties.icon}>{(icon) => <Icon icon={icon()} />}</Show>
        </span>
    );
}
