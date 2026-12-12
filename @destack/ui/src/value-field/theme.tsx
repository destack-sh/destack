import { THEMES } from "@destack/theme/declare";
import { DEFAULT_DISPLAY, Theme, ThemeDefinition } from "@destack/theme";
import * as style from "@destack/style";
import {
    color,
    font,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { For, type JSX } from "@destack/view";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of a theme's input and its cards. */
const styles = style.create({
    cards: {
        display: "grid",
        gap: space[3],
        width: "100%",
    },
    columns: (count: number) => ({
        gridTemplateColumns: `repeat(${String(count)}, minmax(0, 1fr))`,
    }),
    // a card of a theme, ringed while chosen, its name below its preview
    card: {
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        gap: space[2],
        height: "auto",
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        cursor: "pointer",
    },
    preview: {
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        height: `calc(${size[4]} * 1.5)`,
        padding: space[2],
        borderRadius: radius[3],
        backgroundColor: color.background,
        color: color.foreground,
        boxShadow: {
            default: `inset 0 0 0 ${stroke.border} ${color.border}`,
            ":is([data-pressed] *)": `0 0 0 2px ${color.background}, 0 0 0 4px ${color.foreground}`,
        },
    },
    sample: {
        fontFamily: font.display,
        fontSize: "1.25rem",
        lineHeight: 1,
    },
    marks: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    bar: {
        flex: 1,
        height: space[2],
        borderRadius: radius.full,
        backgroundColor: swatch.accentSolid,
    },
    dot: {
        width: space[2],
        height: space[2],
        borderRadius: radius.full,
    },
    name: {
        fontWeight: weight.medium,
        textAlign: "start",
    },
    fill: (fill: string) => ({
        backgroundColor: fill,
    }),
});

/** The most cards in a row: six of 108 pixels with their gaps fill a 720 pixel row. */
const MOST_COLUMNS = 6;

/** The marks of the hues a card shows beside its accent. */
const CARD_HUES = [swatch.redMark, swatch.greenMark, swatch.blueMark];

/** Render the input of a theme: a card of each of Destack's themes, in its own colors. */
export function ThemeInput(properties: ValueInputProperties): JSX.Element {
    // write Destack's own theme as none, every other one whole
    // NOTE #Incomplete: the cards offer Destack's themes alone, until themes other packages declare show
    const [destack] = THEMES;
    const chosen = (): string =>
        ThemeDefinition.safeParse(properties.value).data?.name ?? destack.definition.name;
    const choose = (name: string | undefined): void => {
        const theme = THEMES.find((each) => each.definition.name === name);
        if (theme !== undefined) {
            properties.onValueChange(theme === destack ? null : theme.definition);
        }
    };

    return (
        <ToggleGroup
            xstyle={[styles.cards, styles.columns(columnsOf(THEMES.length))]}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
            value={chosen()}
            disallowEmptySelection
            onValueChange={choose}
        >
            <For each={THEMES}>
                {(theme) => (
                    <ToggleGroupItem value={theme.definition.name} xstyle={styles.card}>
                        <ThemePreview definition={theme.definition} />
                        <span {...style.attrs(text.sm, styles.name)}>
                            {titleOf(theme.definition.name)}
                        </span>
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Render a theme's preview in its own colors and heading font, in the page's appearance. */
function ThemePreview(properties: { readonly definition: ThemeDefinition }): JSX.Element {
    // scope the theme's tokens to the preview, leaving the page's appearance in force
    const variables = (): JSX.CSSProperties => {
        const { "color-scheme": _scheme, ...tokens } = new Theme(properties.definition).variables(
            DEFAULT_DISPLAY,
        );

        return tokens;
    };

    return (
        <span style={variables()} {...style.attrs(styles.preview)}>
            <span {...style.attrs(styles.sample)}>Aa</span>
            <span {...style.attrs(styles.marks)}>
                <span {...style.attrs(styles.bar)} />
                <For each={CARD_HUES}>
                    {(hue) => <span {...style.attrs(styles.dot, styles.fill(hue))} />}
                </For>
            </span>
        </span>
    );
}

/** Count the columns of some cards: all in one row, else the most up to six that fill every row. */
function columnsOf(count: number): number {
    // try each count of columns from the most down to half of it
    const counts = Array.from({ length: MOST_COLUMNS / 2 + 1 }, (_, index) => MOST_COLUMNS - index);
    const filling = counts.find((columns) => count % columns === 0);

    return count <= MOST_COLUMNS ? count : (filling ?? MOST_COLUMNS);
}

/** Write a theme's name as its title. */
function titleOf(name: string): string {
    return `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
}
