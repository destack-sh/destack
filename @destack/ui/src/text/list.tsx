import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { direction } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { createUniqueId, type JSX, useContext } from "@destack/view";
import { Checkbox } from "../checkbox/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextFlow, TextLine, textStyles } from "./flow.tsx";

/** The styles of list blocks. */
const styles = style.create({
    todo: {
        display: "flex",
        alignItems: "flex-start",
    },
    // set the box at the gutter's start, centered on the first line
    box: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "flex-start",
        flexShrink: 0,
        inlineSize: space[5],
        blockSize: "1lh",
    },
    todoText: {
        flexGrow: 1,
        minWidth: 0,
    },
    // an item's text across its whole width, as a selection highlights it
    line: {
        display: "block",
    },
    checked: {
        color: color.mutedForeground,
        textDecorationLine: "line-through",
    },
});

/** Render a list item: its text, then its nested blocks. */
export function TextListBlock(properties: TextBlockProperties): JSX.Element {
    const { reveal } = useContext(TextContext);

    return (
        <li {...style.attrs(direction.row, reveal.isWaiting() && textStyles.marked)}>
            <TextLine block={properties.block} element="span" xstyle={styles.line} />
            <TextFlow blocks={properties.block.blocks} />
        </li>
    );
}

/** Render a todo: its checkbox and its text. */
export function TextTodoBlock(properties: TextBlockProperties): JSX.Element {
    // label the box with the text, and disable it without a handler
    const { onValueChange, reveal } = useContext(TextContext);
    const id = createUniqueId();
    const handler = () => onValueChange();
    const isChecked = () => TextValue.todo.parse(properties.block.value).isChecked;

    return (
        <li {...style.attrs(direction.row, styles.todo, reveal.isWaiting() && textStyles.marked)}>
            <span data-decoration="" contenteditable="false" {...style.attrs(styles.box)}>
                <Checkbox
                    aria-labelledby={id}
                    checked={isChecked()}
                    readOnly={handler() === undefined}
                    onCheckedChange={(checked) =>
                        handler()?.(properties.block, { isChecked: checked })
                    }
                />
            </span>
            <div {...style.attrs(styles.todoText)}>
                <span
                    id={id}
                    {...style.attrs(direction.row, styles.line, isChecked() && styles.checked)}
                >
                    <TextLine block={properties.block} element="span" xstyle={styles.line} />
                </span>
                <TextFlow blocks={properties.block.blocks} />
            </div>
        </li>
    );
}
