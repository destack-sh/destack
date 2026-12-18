import { t } from "@destack/locale";
import {
    type ActionInput,
    type ObjectRow,
    type ObjectType,
    Property,
    PropertyField,
} from "@destack/object";
import { type JsonValue, MergePatch, present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    createUniqueId,
    For,
    handle,
    type JSX,
    LayoutCatalog,
    createSignal,
    Show,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useSetting,
} from "@destack/view";
import { sections } from "@destack/view/setting";
import { ActionButton, ActionSelect } from "../action/index.ts";
import { MenuChoiceCreate } from "../menu/index.ts";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleIndicator,
    CollapsibleTrigger,
} from "../collapsible/index.ts";
import { addOption, addProperty } from "./actions.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ObjectFieldValue,
    Shared,
    ValueField,
    ValueInput,
    ValueLine,
    valueIcon,
} from "../value-field/index.ts";

/** The kinds of values set in place, as a pill does not set them. */
const INLINE_KINDS: ReadonlySet<string> = new Set([
    "number",
    "boolean",
    "json",
    "struct",
    "variant",
]);

/** The kinds of values that take a row of their own under their label, as their members need it. */
const BLOCK_KINDS: ReadonlySet<string> = new Set(["json", "struct", "variant"]);

/** The styles of an object's properties. */
const styles = style.create({
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    // set an action the title has at its end, such as adding one
    title: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // set the labels in one half and the values in the other, as one grid every line shares
    values: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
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
    // set a structure as a section across the row, a line above it, as design tools set them
    section: {
        gridColumn: "1 / -1",
        marginBlockStart: space[2],
        paddingBlockStart: space[2],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    // set the section's title at its start and its caret at its end, a control's height
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: size[2],
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // set the section's members under its header
    members: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        paddingBlockEnd: space[2],
    },
    // a small control drawn as a pill across the value column, as dense property lists draw a value
    value: {
        minWidth: 0,
        paddingInlineStart: space[2],
        paddingInlineEnd: space[3],
        borderRadius: radius.full,
        fontWeight: weight.regular,
        justifySelf: "stretch",
        justifyContent: "flex-start",
    },
    // give an inline input the value column, with room above and below
    input: {
        minWidth: 0,
        paddingBlock: space[1],
    },
    // set a line's values in the halves of the labels and values, as design tools pair X and Y
    line: {
        gridColumn: "1 / -1",
        gridTemplateColumns: "subgrid",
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
    // set the text of chrome, as its controls'
    const id = createUniqueId();

    return (
        <TitleContext value={id}>
            {renderElement(
                "section",
                "object-properties",
                properties,
                [text.chrome, styles.group],
                {
                    "aria-labelledby": id,
                },
            )}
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
    /** The type whose field it shows, set on the objects its place gives. */
    readonly object: ObjectType;
    /** The objects, one or several set together. */
    readonly rows: readonly ObjectRow[];
    /** The field's name. */
    readonly name: string;
}

/** Render a field's label and value: its input, its pill, or the plain value. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    // set a structure under its label across the row, anything else beside its label
    const label = () => <ObjectFieldLabel object={properties.object} name={properties.name} />;
    const input = () => ObjectProperty.input(properties.object, properties.name);
    const isBlock = () => BLOCK_KINDS.has(input()?.type.kind ?? "");

    return (
        <Show
            when={isBlock() && input()}
            fallback={
                <PropertyRow label={label()}>
                    <Show when={input()} fallback={<ObjectPropertyValue {...properties} />}>
                        {(inline) => <ObjectPropertyInput {...properties} input={inline()} />}
                    </Show>
                </PropertyRow>
            }
        >
            {(block) => (
                <ObjectPropertySection {...properties} label={label()}>
                    <ObjectPropertyInput {...properties} input={block()} />
                </ObjectPropertySection>
            )}
        </Show>
    );
}

/** Split fields into lines: neighbouring numbers in pairs, every other field alone. */
ObjectProperty.lines = (object: ObjectType, names: readonly string[]): string[][] =>
    ValueLine.split(names, (name) => ObjectProperty.input(object, name)?.type.kind);

/** Read a field's inline input, for values a pill does not set, such as numbers and structures. */
ObjectProperty.input = (object: ObjectType, name: string): ActionInput | undefined => {
    const input = object.isSettable(name)
        ? object.setter(name).inputs.find((each) => each.name === name)
        : undefined;

    // set a truth in place too where its values have their own looks, as locked and unlocked
    const isTruth =
        input?.type.kind === "choice" &&
        input.type.choices.every((choice) => typeof choice.value === "boolean");

    return input !== undefined && (INLINE_KINDS.has(input.type.kind) || isTruth)
        ? input
        : undefined;
};

/** Render a structure's members as a section the person folds, under its label. */
function ObjectPropertySection(
    properties: ObjectPropertyProperties & {
        readonly label: JSX.Element;
        readonly children: JSX.Element;
    },
): JSX.Element {
    // remember the fold by the type and field, for every object of the type
    const [folded, store] = useSetting(sections);
    const key = () => `${properties.object.key}.${properties.name}`;
    const isOpen = (): boolean => !folded().includes(key());
    const toggle = (open: boolean): void => {
        const others = folded().filter((each) => each !== key());
        void store(open ? others : [...others, key()]);
    };

    return (
        <Collapsible
            open={isOpen()}
            onOpenChange={toggle}
            data-slot="object-property"
            xstyle={styles.section}
        >
            {/* Header: the label, and the caret folding the section */}
            <CollapsibleTrigger xstyle={styles.header}>
                {properties.label}
                <CollapsibleIndicator />
            </CollapsibleTrigger>

            {/* Members */}
            <CollapsibleContent xstyle={styles.members}>{properties.children}</CollapsibleContent>
        </Collapsible>
    );
}

/** Render a field's inline input, and set the field through its action on change. */
function ObjectPropertyInput(
    properties: ObjectPropertyProperties & {
        /** The input that sets it. */
        readonly input: ActionInput;
    },
): JSX.Element {
    // set the field through its action
    const actions = useActions();
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });

    // read the shared value
    const shared = createMemo(() =>
        Shared.of(
            properties.rows.map((row) => row[properties.name] ?? undefined),
            properties.input.type,
        ),
    );

    // write a patched field as a diff, any other field whole
    const isMerged = (): boolean => properties.object.fields[properties.name]?.patch !== undefined;
    const set = (value: JsonValue | undefined) => {
        const before = shared().value;
        const written =
            value === undefined || before === undefined || !isMerged()
                ? (value ?? null)
                : MergePatch.diff(before, value);

        return actions.start(properties.object.setter(properties.name), element() ?? null, {
            [properties.name]: written,
        });
    };

    return (
        <span ref={setElement} {...style.attrs(styles.input)}>
            <ValueField<JsonValue | undefined>
                value={shared().value}
                mixed={shared().mixed}
                onValueChange={set}
                aria-label={properties.input.title(locale())}
                icon={properties.input.icon}
            >
                {(input) => <ValueInput {...input} type={properties.input.type} />}
            </ValueField>
        </span>
    );
}

/** Render the properties a type declares, a line each. */
export function ObjectPropertyLines(
    properties: Omit<ObjectPropertyProperties, "name">,
): JSX.Element {
    // split the declared properties anew only when the type changes
    const lines = createMemo(() =>
        ObjectProperty.lines(properties.object, properties.object.properties),
    );

    return (
        <For each={lines()}>
            {(names) => (
                <ObjectPropertyLine
                    object={properties.object}
                    rows={properties.rows}
                    names={names}
                />
            )}
        </For>
    );
}

/** The properties of a line of an object's properties. */
export interface ObjectPropertyLineProperties {
    /** The type whose fields it shows, set on the objects its place gives. */
    readonly object: ObjectType;
    /** The objects, one or several set together. */
    readonly rows: readonly ObjectRow[];
    /** The fields' names, as ObjectProperty.lines splits them. */
    readonly names: readonly string[];
}

/** Render a line of properties: one field beside its label, or numbers side by side. */
export function ObjectPropertyLine(properties: ObjectPropertyLineProperties): JSX.Element {
    return (
        <Show
            when={properties.names.length > 1}
            fallback={
                <ObjectProperty
                    object={properties.object}
                    rows={properties.rows}
                    name={present(properties.names[0], "a line's field")}
                />
            }
        >
            <ValueLine xstyle={styles.line}>
                <For each={properties.names}>
                    {(name) => (
                        <ObjectPropertyInput
                            object={properties.object}
                            rows={properties.rows}
                            name={name}
                            input={present(
                                ObjectProperty.input(properties.object, name),
                                `the input of field '${name}'`,
                            )}
                        />
                    )}
                </For>
            </ValueLine>
        </Show>
    );
}

/** Render a field's value: the pill that sets it, or the value the objects share as it is. */
function ObjectPropertyValue(properties: ObjectPropertyProperties): JSX.Element {
    // show one object's value where all share it, else that they differ
    const locale = useLocale();
    const shown = () => {
        const values = properties.rows.map((row) => row[properties.name] ?? undefined);

        return Shared.isAlike(values) ? properties.rows[0] : undefined;
    };

    return (
        <Show
            when={properties.object.isSettable(properties.name)}
            fallback={
                <span {...style.attrs(styles.shown)}>
                    <Show when={shown()} fallback={locale().render(t.context("option")`Mixed`)}>
                        {(row) => (
                            <ObjectFieldValue
                                object={properties.object}
                                row={row()}
                                name={properties.name}
                                properties={{}}
                            />
                        )}
                    </Show>
                </span>
            }
        >
            <ActionSelect
                size="sm"
                action={properties.object.setter(properties.name)}
                placeholder={locale().render(t.context("action")`Set`)}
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
    const catalog = new LayoutCatalog(properties.object);

    // read the actions and randomness
    const actions = useActions();
    const { random } = useEnvironment();
    const keyed = () =>
        Object.entries(catalog.active()).map(([name, field]) => ({
            key: Property.keyOf(name),
            field,
        }));

    return (
        <For each={keyed()} keyed={(each) => each.key}>
            {(each) => {
                // add options on the row, running the action where it stands
                const adding = handle(addOption, {
                    run: async ({ values }) => {
                        const { field } = catalog.property(values.key);
                        const added = PropertyField.addOption(field, values.title, random);
                        await catalog.updateProperty(values.key, added).predicted;
                    },
                });
                let row: HTMLElement | undefined;
                const create = async (title: string) => {
                    const element = present(row, `the row of property '${each().key}'`);
                    await actions.run(addOption, element, { key: each().key, title });
                };

                // build the property's setter once per row, as each read of a property runs its expression again
                const setter = createMemo(() =>
                    properties.object.propertySetter(each().key, each().field),
                );
                const select = () => (
                    <ActionSelect
                        size="sm"
                        action={setter()}
                        placeholder={locale().render(t.context("action")`Set`)}
                        icon={each().field.icon ?? valueIcon(each().field.valueType)}
                        xstyle={styles.value}
                    />
                );

                return (
                    <PropertyRow
                        reference={(element) => {
                            row = element;
                            adding(element);
                        }}
                        label={locale().render(
                            present(each().field.label, `property '${each().key}'`),
                        )}
                    >
                        {/* Value, a select's search creating options */}
                        <Show when={each().field.choices !== undefined} fallback={select()}>
                            <MenuChoiceCreate onCreate={create}>{select()}</MenuChoiceCreate>
                        </Show>
                    </PropertyRow>
                );
            }}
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
    // add the property where the button stands, with the builder calls of its type
    const catalog = new LayoutCatalog(properties.object);
    const { random } = useEnvironment();
    const adding = handle(addProperty, {
        run: async ({ values }) => {
            await catalog.addProperty(values.name, PropertyField.of(values.type, random));
        },
    });

    return (
        <ActionButton
            ref={adding}
            action={addProperty}
            icon="plus"
            variant="ghost"
            size="sm"
            xstyle={styles.add}
        />
    );
}

/** Render a property's label beside its value, in the columns of its group. */
function PropertyRow(properties: {
    /** Take the row's element. */
    readonly reference?: (element: HTMLElement) => void;
    /** The label. */
    readonly label: JSX.Element;
    /** The value. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div
            ref={properties.reference}
            data-slot="object-property"
            {...style.attrs(styles.property)}
        >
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

    return <>{locale().capitalize(locale().render(label()))}</>;
}
