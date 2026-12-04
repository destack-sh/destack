import type { Message } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { createContext, createUniqueId, type JSX, useContext, useLocale } from "@destack/view";
import { ActionSelect } from "../action/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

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
    values: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: space[1],
    },
    // a small control drawn as a pill, as dense property lists draw a value
    value: {
        maxWidth: "100%",
        paddingInlineStart: space[2],
        paddingInlineEnd: space[3],
        borderRadius: radius.full,
        fontWeight: weight.medium,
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

/** Render a group's values below each other. */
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
    /** What it shows while empty, such as "Set status". */
    readonly placeholder: Message;
}

/** Render a field's value as a pill, the select that shows and sets it. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    const locale = useLocale();

    return (
        <ActionSelect
            size="sm"
            action={properties.object.setter(properties.name)}
            placeholder={locale.render(properties.placeholder)}
            icon={properties.object.fields[properties.name]?.icon}
            xstyle={styles.value}
        />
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
