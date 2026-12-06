import type { ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import { createContext, createUniqueId, type JSX, useContext, useLocale } from "@destack/view";
import { ActionSelect } from "../action/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ABSENT } from "../value-field/index.ts";

/** The least width of the labels, so values line up across groups: 96 pixels, a two-word label. */
const LABEL_WIDTH = "6rem";

/** The styles of an object's properties. */
const styles = style.create({
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    title: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // set the labels in one column and the values beside them
    values: {
        display: "grid",
        gridTemplateColumns: `minmax(${LABEL_WIDTH}, max-content) minmax(0, 1fr)`,
        alignItems: "center",
        columnGap: space[2],
        rowGap: 0,
    },
    // give each property a control's height, as a menu's rows have
    property: {
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: "subgrid",
        alignItems: "center",
        minHeight: size[2],
    },
    label: {
        color: color.mutedForeground,
    },
    // a small control drawn as a pill, as dense property lists draw a value
    value: {
        maxWidth: "100%",
        paddingInlineStart: space[2],
        paddingInlineEnd: space[3],
        borderRadius: radius.full,
        fontWeight: weight.regular,
        justifySelf: "start",
    },
});

/** The identifier of the title of the nearest group of properties, which labels the group. */
const TitleContext = createContext<string | undefined>(undefined);

/** The properties of a part of an object's properties, its native element's attributes included. */
export type ObjectPropertiesElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a group of an object's properties, labelled by its title. */
export function ObjectProperties(properties: ObjectPropertiesElementProperties): JSX.Element {
    const id = createUniqueId();

    return (
        <TitleContext value={id}>
            {renderElement("section", "object-properties", properties, [text.sm, styles.group], {
                "aria-labelledby": id,
            })}
        </TitleContext>
    );
}

/** Render the title of a group of properties, such as "Properties". */
export function ObjectPropertiesTitle(
    properties: ObjectPropertiesElementProperties<HTMLHeadingElement>,
): JSX.Element {
    return renderElement("h3", "object-properties-title", properties, styles.title, {
        id: useContext(TitleContext),
    });
}

/** Render a group's properties below each other, their labels in one column. */
export function ObjectPropertiesValues(
    properties: ObjectPropertiesElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "object-properties-values", properties, styles.values);
}

/** The properties of an object's property. */
export interface ObjectPropertyProperties {
    /** The type whose field it sets, on the object its place gives. */
    readonly object: ObjectType;
    /** The field's name. */
    readonly name: string;
}

/** Render a field's label, and its value as a pill, the select that shows and sets it. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    return (
        <div data-slot="object-property" {...style.attrs(styles.property)}>
            {/* Label */}
            <span {...style.attrs(styles.label)}>
                <ObjectFieldLabel object={properties.object} name={properties.name} />
            </span>

            {/* Value */}
            <ActionSelect
                size="sm"
                action={properties.object.setter(properties.name)}
                placeholder={ABSENT}
                icon={properties.object.fields[properties.name]?.icon}
                xstyle={styles.value}
            />
        </div>
    );
}

/** Render a field's label, such as "Status". */
export function ObjectFieldLabel(properties: {
    /** The type. */
    readonly object: ObjectType;
    /** The field's name. */
    readonly name: string;
}): JSX.Element {
    const locale = useLocale();
    const label = () =>
        present(
            properties.object.label(properties.name),
            `the label of field '${properties.name}'`,
        );

    return <>{locale.render(label())}</>;
}
