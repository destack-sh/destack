import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of an inspector's groups. */
const styles = style.create({
    // stack the rows, a line across the panel over each group but the first
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        paddingBlock: space[3],
        marginInline: `calc(-1 * (${space[2]} + ${space.rowInset}))`,
        paddingInline: `calc(${space[2]} + ${space.rowInset})`,
        borderBlockStartWidth: { default: stroke.border, ":first-child": 0 },
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    title: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: size[1],
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // set two values side by side
    row: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        alignItems: "end",
        gap: space[2],
    },
    field: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        minWidth: 0,
    },
    wide: {
        gridColumn: "span 2",
    },
    pair: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        columnGap: space[2],
    },
    label: {
        color: color.mutedForeground,
    },
    // join buttons in one filled track
    actions: {
        display: "grid",
        gridAutoFlow: "column",
        gridAutoColumns: "minmax(0, 1fr)",
        justifyItems: "center",
        height: size[1],
        borderRadius: radius[3],
    },
});

/** The properties of an inspector's group and its parts, the native element's included. */
export type InspectorGroupElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a group of related values, such as a shape's position, a line between groups. */
export function InspectorGroup(properties: InspectorGroupElementProperties): JSX.Element {
    return renderElement("section", "inspector-group", properties, [text.sm, styles.group]);
}

/** Render the title of a group, with its actions at the end. */
export function InspectorGroupTitle(
    properties: InspectorGroupElementProperties<HTMLHeadingElement>,
): JSX.Element {
    return renderElement("h3", "inspector-group-title", properties, [text.xs, styles.title]);
}

/** The properties of a value of a row under its label. */
export interface InspectorFieldProperties {
    /** The label over the value, small and quiet. */
    readonly label: string;
    /** Whether it takes both columns, for two values under one label. */
    readonly isPair?: boolean;
    /** The value's control, or two of them. */
    readonly children: JSX.Element;
}

/** Render a value of a row under a small label, such as a width. */
export function InspectorField(properties: InspectorFieldProperties): JSX.Element {
    return (
        <div
            data-slot="inspector-field"
            {...style.attrs(styles.field, properties.isPair === true && styles.wide)}
        >
            <span {...style.attrs(styles.label)}>{properties.label}</span>
            <div {...style.attrs(properties.isPair === true && styles.pair)}>
                {properties.children}
            </div>
        </div>
    );
}

/** Render buttons joined in one track, such as the sides to align to. */
export function InspectorActions(
    properties: InspectorGroupElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "inspector-actions", properties, [surface.track, styles.actions]);
}

/** Render a row of a group: two values side by side. */
export function InspectorRow(
    properties: InspectorGroupElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "inspector-row", properties, styles.row);
}
