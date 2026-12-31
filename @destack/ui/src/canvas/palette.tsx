import * as style from "@destack/style";
import { SwatchName, SWATCHES } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";

/** The styles of a canvas's palette. */
const styles = style.create({
    // set the twelve swatches in two rows of six
    palette: {
        display: "grid",
        gridTemplateColumns: "repeat(6, 1fr)",
        gap: space[1],
    },
    choice: {
        inlineSize: { default: 24, [media.pointerCoarse]: size[3] },
        blockSize: { default: 24, [media.pointerCoarse]: size[3] },
        borderRadius: radius.full,
        borderWidth: 2,
        borderStyle: "solid",
        borderColor: { default: "transparent", ":is([aria-pressed=true])": color.foreground },
        backgroundColor: "transparent",
        padding: 2,
        cursor: "default",
    },
    swatch: {
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        boxSizing: "border-box",
        borderRadius: radius.full,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
    },
    fill: (fill: string) => ({ backgroundImage: fill }),
});

/** Render the colors of some shapes as one round swatch, each color as large a piece of it. */
export function CanvasSwatch(properties: {
    /** The colors. */
    readonly colors: readonly SwatchName[];
}): JSX.Element {
    const fill = () => {
        // cut the circle into a piece for each color
        const share = 360 / properties.colors.length;
        const pieces = properties.colors.map(
            (name, index) =>
                `${swatches[name].mark} ${String(index * share)}deg ${String((index + 1) * share)}deg`,
        );

        return `conic-gradient(${pieces.join(", ")})`;
    };

    return <span {...style.attrs(styles.swatch, styles.fill(fill()))} />;
}

/** Render the swatches a shape is drawn in, the ones it has pressed. */
export function CanvasPalette(properties: {
    /** Report whether a swatch is picked. */
    readonly isPicked: (name: SwatchName) => boolean;
    /** Pick a swatch, from its button. */
    readonly onPick: (name: SwatchName, element: HTMLElement) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <div {...style.attrs(styles.palette)}>
            <For each={SWATCHES}>
                {(name) => (
                    <button
                        type="button"
                        aria-label={locale().render(SwatchName.choices[name].title)}
                        aria-pressed={properties.isPicked(name) ? "true" : "false"}
                        onClick={({ currentTarget }) => properties.onPick(name, currentTarget)}
                        {...style.attrs(state.focus, styles.choice)}
                    >
                        <CanvasSwatch colors={[name]} />
                    </button>
                )}
            </For>
        </div>
    );
}
