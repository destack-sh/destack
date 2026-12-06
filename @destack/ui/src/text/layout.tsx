import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { type JSX, useContext } from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextFlow, TextVoid, textStyles } from "./flow.tsx";

/** The styles of layout blocks. */
const styles = style.create({
    // a rule with a line's spacing on both sides
    divider: {
        marginBlock: space[3],
    },
    // columns of equal width
    columns: (count: number) => ({
        display: "grid",
        gridTemplateColumns: `repeat(${String(Math.max(count, 1))}, minmax(0, 1fr))`,
        gap: space[6],
    }),
    column: {
        minWidth: 0,
    },
});

/** Render columns side by side. */
export function TextColumnsBlock(properties: TextBlockProperties): JSX.Element {
    const { editing } = useContext(TextContext);

    return (
        <div
            {...editing.attributes(properties.block)}
            {...style.attrs(styles.columns(properties.block.blocks.length))}
        >
            <TextFlow blocks={properties.block.blocks} />
        </div>
    );
}

/** Render a column's blocks. */
export function TextColumnBlock(properties: TextBlockProperties): JSX.Element {
    const { editing } = useContext(TextContext);

    return (
        <div {...editing.attributes(properties.block)} {...style.attrs(styles.column)}>
            <TextFlow blocks={properties.block.blocks} />
        </div>
    );
}

/** Render a divider. */
export function TextDividerBlock(properties: TextBlockProperties): JSX.Element {
    const { reveal } = useContext(TextContext);
    const isNew = reveal.isWaiting() || reveal.isFading();

    return (
        <TextVoid block={properties.block}>
            <hr {...style.attrs(styles.divider, isNew && textStyles.fading)} />
        </TextVoid>
    );
}
