import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createContext, type JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The kinds of values that share a line with a neighbour, each marked by its label. */
const LINE_KINDS: ReadonlySet<string> = new Set(["number", "duration"]);

/** How many values one line sets side by side: one in each half, as X and Y. */
const LINE_LENGTH = 2;

/** The styles of a line of values. */
const styles = style.create({
    // set the values in equal halves, never wrapping, as design tools pair X and Y
    line: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        columnGap: space[2],
    },
});

/** Whether a field sits in a line, which marks its input by its label inside it. */
export const ValueLineContext = createContext(false);

/** The properties of a line of values, the native element's attributes included. */
export type ValueLineProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render values side by side in equal halves, such as a box's width and height. */
export function ValueLine(properties: ValueLineProperties): JSX.Element {
    return (
        <ValueLineContext value={true}>
            {renderElement("div", "value-line", properties, styles.line)}
        </ValueLineContext>
    );
}

/** Split items into lines: neighbouring numbers in pairs, every other item alone. */
ValueLine.split = <Item,>(
    items: readonly Item[],
    kind: (item: Item) => string | undefined,
): Item[][] => {
    // collect the lines in order
    const lines: Item[][] = [];
    const isShared = (item: Item): boolean => LINE_KINDS.has(kind(item) ?? "");
    for (const item of items) {
        const last = lines.at(-1);

        // add a number to the open line of numbers
        if (
            isShared(item) &&
            last !== undefined &&
            last.length < LINE_LENGTH &&
            last.every(isShared)
        ) {
            last.push(item);
        }
        // start a new line
        else {
            lines.push([item]);
        }
    }

    return lines;
};
