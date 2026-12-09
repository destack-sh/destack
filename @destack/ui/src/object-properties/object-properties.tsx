import plusIcon from "@destack/icon/phosphor/plus";
import { type ObjectRow, type ObjectType, Property, TextList } from "@destack/object";
import { present, SchemaReference } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createUniqueId,
    For,
    handle,
    type JSX,
    ObjectViewCatalog,
    createSignal,
    Show,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { ActionButton, ActionSelect } from "../action/index.ts";
import { addProperty } from "./actions.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ABSENT, ObjectFieldValue } from "../value-field/index.ts";
import { TagField, TagFieldInput, TagFieldList } from "../tag-field/index.ts";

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
    // set the button under the labels, its text in their column, muted beside the values
    add: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space[2]})`,
        color: color.mutedForeground,
    },
    // set a value nobody sets in line with the pills' text
    shown: {
        minWidth: 0,
        paddingInlineStart: space[2],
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
    /** The type whose field it shows, set on the object its place gives. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field's name. */
    readonly name: string;
}

/** Render a field's label and value: the pill that sets it, or the value as it is. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    return (
        <PropertyRow label={<ObjectFieldLabel object={properties.object} name={properties.name} />}>
            <Show
                when={!ObjectProperty.isTextList(properties.object, properties.name)}
                fallback={<TextListProperty {...properties} />}
            >
                <ObjectPropertyValue {...properties} />
            </Show>
        </PropertyRow>
    );
}

/** Report whether people set a field as a list of texts, one tag each. */
ObjectProperty.isTextList = (object: ObjectType, name: string): boolean => {
    const input = object.isSettable(name)
        ? object.setter(name).inputs.find((each) => each.name === name)
        : undefined;

    return (
        input?.value.kind === "json" &&
        SchemaReference.root(input.value.schema) === "object.text-list"
    );
};

/** Render a list of texts as tags, setting the field as one comes or goes. */
function TextListProperty(properties: ObjectPropertyProperties): JSX.Element {
    // set the field through its action, where the list is
    const actions = useActions();
    const locale = useLocale();
    const [list, setList] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
    const label = () => {
        const declared = properties.object.label(properties.name);

        return declared === undefined ? properties.name : locale.render(declared);
    };
    const texts = () => {
        const value = properties.row[properties.name];

        return value === undefined || value === null ? [] : TextList.parse(value);
    };
    const set = (value: readonly string[]) =>
        actions.start(properties.object.setter(properties.name), list() ?? null, {
            [properties.name]: [...value],
        });

    return (
        <TagField
            ref={setList}
            variant="plain"
            aria-label={label()}
            value={texts()}
            onValueChange={set}
        >
            <TagFieldList />
            <TagFieldInput
                aria-label={label()}
                placeholder={texts().length === 0 ? ABSENT : undefined}
            />
        </TagField>
    );
}

/** Render a field's value: the pill that sets it, or the value as it is. */
function ObjectPropertyValue(properties: ObjectPropertyProperties): JSX.Element {
    return (
        <Show
            when={properties.object.isSettable(properties.name)}
            fallback={
                <span {...style.attrs(styles.shown)}>
                    <ObjectFieldValue
                        object={properties.object}
                        row={properties.row}
                        name={properties.name}
                        properties={{}}
                    />
                </span>
            }
        >
            <ActionSelect
                size="sm"
                action={properties.object.setter(properties.name)}
                placeholder={ABSENT}
                icon={properties.object.fields[properties.name]?.icon}
                xstyle={styles.value}
            />
        </Show>
    );
}

/** The properties of an object's custom properties. */
export interface ObjectCustomPropertiesProperties {
    /** The type whose properties it shows, set on the object its place gives. */
    readonly object: ObjectType;
}

/** Render the properties people add to a type in the space, each label and pill setting it. */
export function ObjectCustomProperties(properties: ObjectCustomPropertiesProperties): JSX.Element {
    // follow the type's active properties in the space, by key
    const locale = useLocale();
    const catalog = new ObjectViewCatalog(properties.object, []);
    const keyed = () =>
        Object.entries(catalog.active()).map(([name, field]) => ({
            key: Property.keyOf(name),
            field,
        }));

    return (
        <For each={keyed()} keyed={(each) => each.key}>
            {(each) => (
                <PropertyRow
                    label={locale.render(present(each().field.label, `property '${each().key}'`))}
                >
                    <ActionSelect
                        size="sm"
                        action={properties.object.propertySetter(each().key, each().field)}
                        placeholder={ABSENT}
                        xstyle={styles.value}
                    />
                </PropertyRow>
            )}
        </For>
    );
}

/** The properties of the button adding a property. */
export interface ObjectPropertyAddProperties {
    /** The type the property goes on. */
    readonly object: ObjectType;
}

/** Render the button adding a property to a type in the space, by the name and type people give. */
export function ObjectPropertyAdd(properties: ObjectPropertyAddProperties): JSX.Element {
    // add the property where the button stands, with the field of its type as one builder call
    const catalog = new ObjectViewCatalog(properties.object, []);
    const adding = handle(addProperty, {
        run: async ({ values }) => {
            await catalog.addProperty(values.name, [{ builder: values.type, arguments: [] }]);
        },
    });

    return (
        <ActionButton
            ref={adding}
            action={addProperty}
            icon={plusIcon}
            variant="ghost"
            size="sm"
            xstyle={styles.add}
        />
    );
}

/** Render a property's label beside its value, in the columns of its group. */
function PropertyRow(properties: {
    /** The label. */
    readonly label: JSX.Element;
    /** The value. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div data-slot="object-property" {...style.attrs(styles.property)}>
            {/* Label */}
            <span {...style.attrs(styles.label)}>{properties.label}</span>

            {/* Value */}
            {properties.children}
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
