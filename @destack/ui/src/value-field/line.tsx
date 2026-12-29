import type { ActionType } from "@destack/object";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createContext, type JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ChoiceInput } from "./input.tsx";

/** How many values one line sets side by side: one in each half, as X and Y. */
const LINE_LENGTH = 2;

/** The styles of a line of values. */
const styles = style.create({
    // set the values in equal halves, never wrapping, as design tools pair X and Y
    line: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        alignItems: "center",
        columnGap: space[2],
    },
});

/** How a field in a line marks its input inside: by its title, or by the title's first letter. */
export type ValueLineMark = "title" | "letter";

/** The mark of the fields of the line around, null outside a line. */
export const ValueLineContext = createContext<ValueLineMark | null>(null);

/** The properties of a line of values, the native element's attributes included. */
export type ValueLineProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render values side by side in equal halves, such as a box's width and height. */
export function ValueLine(properties: ValueLineProperties): JSX.Element {
    return (
        <ValueLineContext value="title">
            {renderElement("div", "value-line", properties, styles.line)}
        </ValueLineContext>
    );
}

/** Split items into lines by their types: small neighbours in pairs, every other item alone. */
ValueLine.split = <Item,>(
    items: readonly Item[],
    typeOf: (item: Item) => ActionType | undefined,
): Item[][] => {
    // pair numbers, durations and booleans with icons
    const isSmall = (item: Item): boolean => {
        const type = typeOf(item);

        return (
            type !== undefined &&
            (type.kind === "number" || type.kind === "duration" || ChoiceInput.isBoolean(type))
        );
    };

    // collect the lines in order
    const lines: Item[][] = [];
    for (const item of items) {
        const last = lines.at(-1);

        // add a small value to the open line
        if (
            isSmall(item) &&
            last !== undefined &&
            last.length < LINE_LENGTH &&
            last.every(isSmall)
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
