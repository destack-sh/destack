import type { IconName } from "@destack/icon";
import { argument, type Message, type NumberFormat, t } from "@destack/locale";
import {
    customizable,
    type Action,
    ActionInput,
    type ActionInputs,
    type ActionType,
    addProperty,
    type Choice,
    type Field,
    ObjectAppearance,
    type ObjectRow,
    type ObjectType,
    Place,
    Property,
    property,
    PropertyField,
    type ValuesOf,
    ValueType,
} from "@destack/object";
import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { HUES, SwatchName } from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import {
    ActionRegistry,
    createContext,
    type Accessor,
    createEffect,
    createMemo,
    createUniqueId,
    For,
    handle,
    type JSX,
    LayoutCatalog,
    createSignal,
    type Signal,
    place,
    onCleanup,
    Match,
    Switch,
    until,
    untrack,
    Show,
    useActionContext,
    useAction,
    useActions,
    useEnvironment,
    useContext,
    useLocale,
    useObjectAppearance,
    useSetting,
} from "@destack/view";
import { sections } from "@destack/view/setting";
import { ActionButton, ActionSelect, FieldButton } from "../action/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Input } from "../input/index.ts";
import { Editable, EditableInput } from "../editable/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectPath } from "@destack/view/declare";
import { linkRowMarker } from "../link-list/marker.stylex.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { LineText } from "../line-text/index.ts";
import { PanelAdd, panelAdd, PanelAddEnd, PanelSectionList, useIsBrief } from "../panel/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import { sheet } from "../field/sheet.stylex.ts";
import { MenuChoiceCreate } from "../menu/index.ts";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleIndicator,
    CollapsibleTrigger,
} from "../collapsible/index.ts";
import type { OpenReason } from "../layer/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import {
    ChoiceInput,
    memberOf,
    ObjectFieldValue,
    Shared,
    useSchemaInputs,
    ValueField,
    ValueInput,
    ValueLine,
} from "../value-field/index.ts";

/** The kinds of values set in place, as a pill does not set them. */
const INLINE_KINDS: ReadonlySet<string> = new Set([
    "number",
    "boolean",
    "json",
    "struct",
    "variant",
]);

/** The answer of adding an option to a select: the option's key. */
const ADDED = schema.object({ key: schema.string() });

/** The formats people pick for a number property, each with a number it writes as a sample. */
const NUMBER_FORMATS = [
    { key: "number", title: t.context("option")`Number`, format: null, sample: 1234.5 },
    {
        key: "percent",
        title: t.context("option")`Percent`,
        format: { style: "percent" },
        sample: 0.25,
    },
    {
        key: "USD",
        title: t.context("option")`US dollar`,
        format: { style: "currency", currency: "USD" },
        sample: 1234.5,
    },
    {
        key: "EUR",
        title: t.context("option")`Euro`,
        format: { style: "currency", currency: "EUR" },
        sample: 1234.5,
    },
    {
        key: "GBP",
        title: t.context("option")`Pound sterling`,
        format: { style: "currency", currency: "GBP" },
        sample: 1234.5,
    },
    {
        key: "CHF",
        title: t.context("option")`Swiss franc`,
        format: { style: "currency", currency: "CHF" },
        sample: 1234.5,
    },
    {
        key: "JPY",
        title: t.context("option")`Japanese yen`,
        format: { style: "currency", currency: "JPY" },
        sample: 1234,
    },
] as const satisfies readonly {
    readonly key: string;
    readonly title: Message;
    readonly format: NumberFormat | null;
    readonly sample: number;
}[];

/** The styles of an object's properties. */
const styles = style.create({
    // leave the lines in their container's layout
    lines: {
        display: "contents",
    },
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
    // set an action beside the title at the end, such as adding one
    heading: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: size.row,
    },
    title: {
        margin: 0,
        color: color.foreground,
        fontWeight: weight.regular,
    },
    // set the labels and values in the columns of a property sheet, as one grid every line shares
    values: {
        display: "grid",
        gridTemplateColumns: sheet.columns,
        alignItems: "center",
        columnGap: space[4],
        rowGap: 0,
    },
    // give each property a control's height, as a menu's rows have
    property: {
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: "subgrid",
        alignItems: "center",
        minHeight: size.row,
    },
    // set the label on the first line of a taller value
    label: {
        display: "grid",
        alignItems: "center",
        justifyItems: "start",
        alignSelf: "start",
        minWidth: 0,
        minHeight: size.row,
        color: color.mutedForeground,
    },
    // center the icon under a card's avatar
    labelIcon: {
        justifyItems: "center",
    },
    // line the values up with the title beside a card's avatar
    valuesBesideIcons: {
        gridTemplateColumns: `${size[3]} minmax(0, 1fr)`,
        columnGap: space[3],
    },
    // set a format's sample at the end of its item, quieter than its title
    sample: {
        marginInlineStart: "auto",
        paddingInlineStart: space[4],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // set an option's title across its menu, inset like its items
    optionTitle: {
        display: "grid",
        padding: space[1],
    },
    // set a custom property's name as a quiet button, lit as it opens its menu
    name: {
        all: "unset",
        boxSizing: "border-box",
        maxInlineSize: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        paddingInline: space[1],
        marginInline: `calc(-1 * ${space[1]})`,
        borderRadius: radius[2],
        color: color.mutedForeground,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
            ":focus-visible": color.muted,
            ":is([aria-expanded=true])": color.muted,
        },
    },
    // set a structure as a section across the row
    section: {
        gridColumn: "1 / -1",
        marginBlockStart: { default: space[2], ":first-child": 0 },
    },
    // set the section's title at its start and its caret at its end, a control's height
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: size.row,
        color: color.foreground,
        fontWeight: weight.regular,
    },
    // set the section's members under its header
    members: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        paddingBlockEnd: space[2],
    },
    // a small control drawn as a pill across the value column, as dense property lists draw a value
    //  its value starting where a shown one starts, inside its border
    value: {
        minWidth: 0,
        paddingInlineStart: `calc(${space[2]} - ${stroke.border})`,
        paddingInlineEnd: `calc(${space[3]} - ${stroke.border})`,
        borderRadius: radius.full,
        fontWeight: weight.regular,
        justifySelf: "stretch",
        justifyContent: "flex-start",
        // line its icon up with the values around, its padding outside their column
        marginInlineStart: `calc(-1 * ${space[2]})`,
        // mute an empty value
        color: {
            default: null,
            ":is([data-empty]):not(:hover, :focus-visible, [aria-expanded=true])":
                color.mutedForeground,
        },
    },
    // stack a list's items in the value column
    items: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
    },
    // set a line before the buttons at its end
    item: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        minWidth: 0,
        minHeight: size.row,
    },
    // show the buttons of the line that is pointed at
    //  on a touch screen always, except an object's, which its menu has
    actions: {
        display: {
            default: "flex",
            [style.when.ancestor(":is([data-object])", linkRowMarker)]: "none",
            [media.hover]: "flex",
        },
        flexShrink: 0,
        color: color.mutedForeground,
        opacity: {
            default: 1,
            [media.hover]: {
                default: 0,
                ":focus-within": 1,
                [style.when.ancestor(":hover", linkRowMarker)]: 1,
            },
        },
    },
    text: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // shorten a long line before the button at its end
    fit: {
        flexShrink: 1,
        overflow: "hidden",
    },
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // give an inline input the value column, with room above and below
    input: {
        minWidth: 0,
        paddingBlock: space[1],
    },
    // let a member fill its column
    member: {
        display: "grid",
        minWidth: 0,
    },
    // give a variant the whole row, its members under its kind
    variant: {
        gridColumn: "1 / -1",
        display: "grid",
    },
    // leave the box to the properties inside
    adder: {
        display: "contents",
    },
    // set a line's values in halves across the row, as design tools pair X and Y
    line: {
        gridColumn: "1 / -1",
    },
    // line a value nobody sets up with the title, as the pills' icons
    shown: {
        minWidth: 0,
    },
});

/** The identifier of the title of the nearest group of properties, which labels the group. */
const TitleContext = createContext<string | undefined>(undefined);

/** The key of the property last added, whose name opens to rename it, none at first. */
const NamingContext = createContext<Signal<string | undefined> | undefined>(undefined);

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

/** Render a group's title with what stands beside it, such as an action, apart from its name. */
export function ObjectPropertiesHeader(
    properties: ObjectPropertiesElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "object-properties-header", properties, styles.heading, {
        "data-edge": "end" as const,
    });
}

/** Render the title of a group of properties, such as "Properties". */
export function ObjectPropertiesTitle(
    properties: ObjectPropertiesElementProperties<HTMLHeadingElement>,
): JSX.Element {
    return renderElement("h3", "object-properties-title", properties, [text.sm, styles.title], {
        id: useContext(TitleContext),
    });
}

/** Render a group's properties below each other, their labels in one column. */
export function ObjectPropertiesValues(
    properties: ObjectPropertiesElementProperties<HTMLDivElement>,
): JSX.Element {
    const isBrief = useIsBrief();

    return renderElement("div", "object-properties-values", properties, [
        styles.values,
        isBrief && styles.valuesBesideIcons,
    ]);
}

/** The properties of an object's property. */
export interface ObjectPropertyProperties {
    /** The type whose field it shows. */
    readonly object: ObjectType;
    /** The objects, one or several set together. */
    readonly rows: readonly ObjectRow[];
    /** The field's name. */
    readonly name: string;
}

/** The properties of a field shown by its label. */
interface ObjectFieldProperties extends ObjectPropertyProperties {
    /** Whether the person sets it now. */
    readonly isSettable: boolean;
}

/** Render a field's label and value, unless nobody sets it and no object has one. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    // leave out what the person does not set and no object has
    const isSettable = useSettable(properties);
    const isShown = () =>
        isSettable() || properties.rows.some((row) => (row[properties.name] ?? null) !== null);

    // list one without a value among what a card can take, a list by its own button
    const isBrief = useIsBrief();
    const isEmpty = () =>
        properties.rows.every((row) =>
            JsonValue.isEmpty(properties.object.value(row, properties.name)),
        );
    const inputs = useSchemaInputs();
    const isAdded = () => {
        const input = properties.object.setterInput(properties.name);

        return isBrief && isEmpty() && input && inputs.placement(input.type) !== "rows";
    };

    return (
        <Show when={isShown()}>
            <Show
                when={isAdded()}
                fallback={<ObjectPropertyField {...properties} isSettable={isSettable()} />}
            >
                <PanelAdd>
                    <ObjectPropertyButton {...properties} />
                </PanelAdd>
            </Show>
        </Show>
    );
}

/** Render an unset property in the list of what to add, which opens its input. */
export function ObjectPropertyButton(properties: ObjectPropertyProperties): JSX.Element {
    // find an object with a value
    const set = () =>
        properties.rows.find(
            (row) => !JsonValue.isEmpty(properties.object.value(row, properties.name)),
        );

    // read a value of words, whose input opens beside the button
    const phrase = () => {
        const given = properties.object.setterInput(properties.name);

        return given !== undefined && ValueType.isPhrase(given.type) ? given : undefined;
    };
    const content = () => (
        <>
            <Show when={properties.object.setter(properties.name).icon}>
                {(shown) => <Icon icon={shown()} />}
            </Show>
            <Show
                when={set()}
                fallback={<ObjectFieldLabel object={properties.object} name={properties.name} />}
            >
                {(row) => (
                    <ObjectFieldValue
                        object={properties.object}
                        row={row()}
                        name={properties.name}
                        properties={{}}
                    />
                )}
            </Show>
        </>
    );

    // offer only what the person sets now
    const isSettable = useSettable(properties);

    return (
        <Show when={isSettable()}>
            <Show
                when={phrase()}
                fallback={
                    <FieldButton
                        object={properties.object}
                        name={properties.name}
                        xstyle={panelAdd.item}
                    >
                        {content()}
                    </FieldButton>
                }
            >
                {(given) => (
                    <ObjectPropertyPhrase
                        {...properties}
                        isSettable
                        input={given()}
                        xstyle={panelAdd.item}
                    >
                        {content()}
                    </ObjectPropertyPhrase>
                )}
            </Show>
        </Show>
    );
}

/** Render a field's label and value: its input, its pill, or the plain value. */
function ObjectPropertyField(properties: ObjectFieldProperties): JSX.Element {
    // read the field's input, and how it lies to its label
    const label = () => <ObjectFieldLabel object={properties.object} name={properties.name} />;
    const input = () =>
        properties.object.isSettable(properties.name, properties.rows)
            ? ObjectProperty.input(properties.object, properties.name)
            : undefined;
    const inputs = useSchemaInputs();
    const item = () => {
        const type = input()?.type;

        return type !== undefined && inputs.placement(type) === "rows"
            ? ActionInput.item(type)
            : undefined;
    };
    const phrase = () => {
        const given = input();

        return given !== undefined && ValueType.isPhrase(given.type) ? given : undefined;
    };
    const isVariant = () => input()?.type.kind === "variant";
    const isBlock = () => {
        const given = input();

        return given !== undefined && !isVariant() && inputs.placement(given.type) !== "inline";
    };

    return (
        <Switch
            fallback={
                <PropertyRow icon={properties.object.fieldIcon(properties.name)} label={label()}>
                    <Show
                        when={properties.isSettable ? input() : undefined}
                        fallback={<ObjectPropertyValue {...properties} />}
                    >
                        {(inline) => <ObjectPropertyInput {...properties} input={inline()} />}
                    </Show>
                </PropertyRow>
            }
        >
            {/* A list, one line for each item */}
            <Match when={item()}>
                {(type) => <ObjectPropertyList {...properties} label={label()} item={type()} />}
            </Match>

            {/* A value read as words, which opens its input */}
            <Match when={phrase()}>
                {(given) => (
                    <PropertyRow
                        icon={properties.object.fieldIcon(properties.name)}
                        label={label()}
                    >
                        <ObjectPropertyPhrase {...properties} input={given()} />
                    </PropertyRow>
                )}
            </Match>

            {/* A structure, under its label */}
            <Match when={properties.isSettable && isBlock() && input()}>
                {(block) => (
                    <ObjectPropertySection {...properties} label={label()}>
                        <ObjectPropertyInput {...properties} input={block()} />
                    </ObjectPropertySection>
                )}
            </Match>

            {/* A variant, whose kind sits beside its label */}
            <Match when={properties.isSettable && isVariant() && input()}>
                {(variant) => (
                    <div data-slot="object-property" {...style.attrs(styles.variant)}>
                        <ObjectPropertyInput {...properties} input={variant()} />
                    </div>
                )}
            </Match>
        </Switch>
    );
}

/** Render a list as one line for each item, and the button adding one among the panel's. */
function ObjectPropertyList(
    properties: ObjectFieldProperties & {
        /** The label. */
        readonly label: JSX.Element;
        /** The type of each item. */
        readonly item: ActionType;
    },
): JSX.Element {
    // read the items the objects share, none where they differ
    const locale = useLocale();
    const items = (): readonly JsonValue[] | undefined => {
        const values = properties.rows.map((row) => properties.object.value(row, properties.name));

        return Shared.isAlike(values)
            ? schema.array(schema.json()).parse(values[0] ?? [])
            : undefined;
    };

    // show the row of an empty list of a key property, except in a card
    const isBrief = useIsBrief();
    const isEmpty = () => items()?.length === 0;
    const isShown = () =>
        !isBrief && properties.isSettable && properties.object.card.includes(properties.name);

    // write the list from its row, and from the button that adds to it
    const [row, setRow] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
    const [adder, setAdder] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const setter = useSetter(properties, row);
    const creator = useSetter(properties, adder);
    const write = (next: readonly JsonValue[]) => setter.write([...next]);
    const setterOf = () => properties.object.setter(properties.name);

    // write an item on one line
    const lineOf = (value: JsonValue): string => {
        const { item } = properties;
        const structure = ActionInput.structure(item) ?? item;

        return structure.kind === "struct" || structure.kind === "variant"
            ? ValueType.line(structure, schema.jsonObject().parse(value), locale())
            : ValueType.plain(structure, value, locale());
    };

    return (
        <>
            {/* Items */}
            <Show when={!isEmpty() || isShown()}>
                <PropertyRow
                    icon={properties.object.fieldIcon(properties.name)}
                    label={properties.label}
                >
                    <Show
                        when={items()}
                        fallback={
                            <span {...style.attrs(styles.shown)}>
                                {locale().render(t.context("option")`Mixed`)}
                            </span>
                        }
                    >
                        {(shown) => (
                            <div ref={setRow} {...style.attrs(styles.items)}>
                                <For each={shown()} keyed={false}>
                                    {(value, index) => (
                                        <Show
                                            when={properties.isSettable}
                                            fallback={
                                                <span {...style.attrs(styles.shown)}>
                                                    <LineText text={lineOf(value())} />
                                                </span>
                                            }
                                        >
                                            <ObjectPropertyItem>
                                                <ObjectPropertyPopover
                                                    type={properties.item}
                                                    value={value()}
                                                    title={setterOf().title}
                                                    onValueChange={(next) =>
                                                        write(shown().with(index, next))
                                                    }
                                                    xstyle={[styles.value, styles.fit]}
                                                >
                                                    <span {...style.attrs(styles.text)}>
                                                        <LineText text={lineOf(value())} />
                                                    </span>
                                                </ObjectPropertyPopover>
                                                <ObjectPropertyItemActions>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        isIconOnly
                                                        aria-label={locale().render(
                                                            t.context("action")`Remove`,
                                                        )}
                                                        onClick={() =>
                                                            void write(shown().toSpliced(index, 1))
                                                        }
                                                    >
                                                        <Icon icon="x" />
                                                    </Button>
                                                </ObjectPropertyItemActions>
                                            </ObjectPropertyItem>
                                        </Show>
                                    )}
                                </For>

                                {/* First item, for a list a card shows */}
                                <Show when={isEmpty()}>
                                    <ObjectPropertyPopover
                                        type={properties.item}
                                        value={undefined}
                                        title={setterOf().title}
                                        onValueChange={(next) => write([next])}
                                        aria-label={locale().render(setterOf().title)}
                                        xstyle={[styles.value, styles.quiet]}
                                    >
                                        {locale().render(t.context("action")`Set`)}
                                    </ObjectPropertyPopover>
                                </Show>
                            </div>
                        )}
                    </Show>
                </PropertyRow>
            </Show>

            {/* One more */}
            <Show when={!properties.isSettable || (isEmpty() && isShown()) ? undefined : items()}>
                {(shown) => (
                    <PanelAdd>
                        <span ref={setAdder} {...style.attrs(styles.adder)}>
                            <ObjectPropertyPopover
                                type={properties.item}
                                value={undefined}
                                title={setterOf().title}
                                onValueChange={(next) => creator.write([...shown(), next])}
                                xstyle={panelAdd.item}
                            >
                                <Show when={setterOf().icon}>
                                    {(name) => <Icon icon={name()} />}
                                </Show>
                                {properties.label}
                            </ObjectPropertyPopover>
                        </span>
                    </PanelAdd>
                )}
            </Show>
        </>
    );
}

/** Render a value as the words it reads as, which open its input. */
function ObjectPropertyPhrase(
    properties: ObjectFieldProperties & {
        /** The input that sets it. */
        readonly input: ActionInput;
        /** The styles of the button, a value's by default. */
        readonly xstyle?: ButtonProperties["xstyle"];
        /** What the button shows, the value by default. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    // read the value the objects share, and write it through its action
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const setter = useSetter(properties, element);
    const values = () =>
        properties.rows.map((row) => properties.object.value(row, properties.name));
    const shared = () => (Shared.isAlike(values()) ? values()[0] : undefined);
    const words = () => {
        const value = shared();

        // name the difference, the value, or what a person does without one
        return !Shared.isAlike(values())
            ? locale().render(t.context("option")`Mixed`)
            : value === undefined || value === null
              ? locale().render(t.context("action")`Set`)
              : ValueType.plain(properties.input.type, value, locale());
    };

    return (
        <Show
            when={properties.isSettable}
            fallback={
                <span {...style.attrs(styles.shown)}>
                    <LineText text={words()} />
                </span>
            }
        >
            <span ref={setElement} {...style.attrs(styles.member)}>
                <ObjectPropertyPopover
                    type={properties.input.type}
                    value={shared()}
                    title={properties.object.setter(properties.name).title}
                    onValueChange={(next) => setter.write(next)}
                    aria-label={
                        JsonValue.isEmpty(shared())
                            ? locale().render(properties.object.setter(properties.name).title)
                            : undefined
                    }
                    xstyle={
                        properties.xstyle ?? [
                            styles.value,
                            JsonValue.isEmpty(shared()) && styles.quiet,
                        ]
                    }
                >
                    {properties.children ?? <LineText text={words()} />}
                </ObjectPropertyPopover>
            </span>
        </Show>
    );
}

/** Render a button that opens the input of a value, set once it closes and dropped on Escape. */
function ObjectPropertyPopover(properties: {
    /** The type of the value. */
    readonly type: ActionType;
    /** The value, absent for a new one. */
    readonly value: JsonValue | undefined;
    /** What the input sets. */
    readonly title: Message;
    /** Handle the value the person leaves the input with. */
    readonly onValueChange: (value: JsonValue) => Promise<void>;
    /** What the button does, where what it shows does not say it. */
    readonly "aria-label"?: string | undefined;
    /** The styles of the button. */
    readonly xstyle: ButtonProperties["xstyle"];
    /** What the button shows. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow what the person types until the input closes
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);
    const [draft, setDraft] = createSignal<JsonValue | undefined>(undefined);
    const change = (next: boolean, reason?: OpenReason): void => {
        // write what differs once it closes, unless Escape drops it
        const typed = untrack(draft);
        if (
            !next &&
            reason !== "escape-key" &&
            typed !== undefined &&
            typed !== null &&
            !JsonValue.equals(
                typed,
                untrack(() => properties.value),
            )
        ) {
            properties.onValueChange(typed).catch(reportError);
        }

        // forget it and open or close
        setDraft(undefined);
        setOpen(next);
    };
    const title = () => locale().render(properties.title);

    // close on Enter, unless a control or a composed character takes it
    const closeOnEnter = (event: KeyboardEvent): void => {
        const isButton = event.target instanceof Element && event.target.closest("button") !== null;
        if (event.key === "Enter" && !event.defaultPrevented && !event.isComposing && !isButton) {
            event.preventDefault();
            change(false);
        }
    };

    return (
        <Popover open={isOpen()} onOpenChange={(next, { reason }) => change(next, reason)}>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        aria-label={properties["aria-label"]}
                        variant="ghost"
                        size="sm"
                        xstyle={properties.xstyle}
                    />
                )}
            >
                {properties.children}
            </PopoverTrigger>
            <PopoverContent align="start" aria-label={title()}>
                <div onKeyDown={closeOnEnter}>
                    <ValueInput
                        type={properties.type}
                        value={draft() ?? properties.value}
                        mixed={false}
                        placeholder={undefined}
                        disabled={undefined}
                        onValueChange={(next) => {
                            setDraft(() => next);
                        }}
                        aria-label={title()}
                    />
                </div>
            </PopoverContent>
        </Popover>
    );
}

/** Split fields into lines: neighbouring small values in pairs, every other field alone. */
ObjectProperty.lines = (object: ObjectType, names: readonly string[]): string[][] =>
    ValueLine.split(names, (name) => ObjectProperty.input(object, name)?.type);

/** Read a field's inline input, for values a pill does not set, such as numbers and structures. */
ObjectProperty.input = (object: ObjectType, name: string): ActionInput | undefined => {
    const input = object.setterInput(name);

    // set a preset in place, and a boolean whose values have titles, as locked and unlocked
    return input !== undefined &&
        (INLINE_KINDS.has(input.type.kind) ||
            ChoiceInput.isBoolean(input.type) ||
            object.presets.has(name))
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

/** Read the kind a value gives alone, without members, absent for any other value. */
function kindOf(value: JsonValue | undefined): string | undefined {
    return schema.object({ kind: schema.string() }).safeParse(value).data?.kind;
}

/** Render a field's inline input, and set the field through its action on change. */
function ObjectPropertyInput(
    properties: ObjectPropertyProperties & {
        /** The input that sets it. */
        readonly input: ActionInput;
        /** Whether it offers no empty value, as a field with a default does not. */
        readonly isRequired?: boolean;
        /** The StyleX styles around the input, a row's room by default. */
        readonly xstyle?: style.Styles;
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
            properties.rows.map((row) => properties.object.value(row, properties.name)),
            properties.input.type,
        ),
    );

    // leave out a struct's members that one of the objects does not show
    const context = useActionContext();
    const type = createMemo((): ActionInput["type"] => {
        // keep any other type whole
        const { object, name, rows, input } = properties;
        if (input.type.kind !== "struct") {
            return input.type;
        }

        // keep the members every object shows
        const members = input.type.members.filter((member) =>
            rows.every((row) =>
                ObjectAppearance.isShown(object, `${name}.${member.name}`, row, context()),
            ),
        );

        return { ...input.type, members };
    });

    // write a change
    const setter = useSetter(properties, element);
    const retained = useRetained(properties, () => shared().value);
    const isSettable = useSettable(properties);
    const { clock } = useEnvironment();
    const set = (value: JsonValue | undefined) => {
        // give each object that takes another kind of period the days it had
        const { object, name, rows } = properties;
        const { timed } = object;
        const kind = kindOf(value);
        if (
            timed?.field === name &&
            kind !== undefined &&
            rows.some((row) => kindOf(row[name]) !== kind)
        ) {
            const moment = { now: clock.now(), timeZone: locale().timeZone };
            const action = object.setter(name);
            for (const row of rows) {
                actions.start(action, element() ?? null, {
                    ...action.on([object.reference(row.scope, row.id)]),
                    ...timed.convert(row, kind, moment),
                });
            }
            return undefined;
        }

        // write what changed of the value over every object
        const before = shared().value;
        const field = object.fields[name];
        const written =
            value === undefined || before === undefined || field === undefined
                ? (value ?? null)
                : field.diff(before, value);

        return retained.write(value, () => setter.write(written));
    };

    // show the values no choice of a preset matches as custom
    const isPreset = () => properties.object.presets.has(properties.name);
    const custom = () => (isPreset() ? locale().render(t.context("option")`Custom`) : undefined);

    // head a variant by its label, beside its kind
    const isVariant = () => properties.input.type.kind === "variant";

    return (
        <span ref={setElement} {...style.attrs(properties.xstyle ?? styles.input)}>
            <ValueField<JsonValue | undefined>
                value={retained.value()}
                mixed={shared().mixed}
                onValueChange={set}
                onHighlightChange={(value) => setter.preview(value)}
                label={isVariant() ? properties.input.title(locale()) : undefined}
                layout={isVariant() ? "fieldset" : "control"}
                disabled={!isSettable()}
                readonly={actions.isEnded()}
                aria-label={properties.input.title(locale())}
                icon={properties.input.icon}
                required={isPreset() || properties.isRequired === true}
            >
                {(input) => <ValueInput {...input} type={type()} placeholder={custom()} />}
            </ValueField>
        </span>
    );
}

/** Whether the objects around a property lock it, as an archived canvas does with its shapes. */
export const PropertyLockContext = createContext<Accessor<boolean>>(() => false);

/** Follow whether the person sets a property of some objects now. */
function useSettable(properties: ObjectPropertyProperties): Accessor<boolean> {
    // require the permission of the action that sets it
    const { clock } = useEnvironment();
    const isEnclosed = useContext(PropertyLockContext);
    const setting = useAction(() => {
        // set nothing without objects
        const { object, name, rows } = properties;
        if (rows.length === 0 || !object.isSettable(name, rows)) {
            return undefined;
        }
        const action = object.setter(name);
        const given = action.on(rows.map((row) => object.reference(row.scope, row.id)));

        return { action, given, isFollowed: false };
    });

    // require a setter, and a phase of the objects and what they are in that allows changes
    return () =>
        properties.object.isSettable(properties.name, properties.rows) &&
        !isEnclosed() &&
        setting.isPermitted() !== false &&
        !properties.rows.some((row) => properties.object.lifecycle.isLocked(row, clock.now()));
}

/** Write and preview a property through its setter. */
function useSetter(
    properties: ObjectPropertyProperties,
    element: Accessor<HTMLElement | undefined>,
): {
    /** Set the property. */
    readonly write: (value: JsonValue) => Promise<void>;
    /** Preview a value, undefined to stop. */
    readonly preview: (value: JsonValue | undefined) => void;
} {
    // stop the preview with the control
    const actions = useActions();
    let shown: { readonly value: JsonValue; readonly stop: (() => void) | undefined } | undefined;
    const end = () => {
        shown?.stop?.();
        shown = undefined;
    };
    onCleanup(end);
    const setter = () => properties.object.setter(properties.name);

    return {
        write: (value) => {
            // replace the preview by the write
            const run = actions.apply(setter(), element() ?? null, { [properties.name]: value });
            end();

            return run;
        },
        preview: (value) => {
            // leave a value that shows already
            if (JsonValue.equals(shown?.value, value)) {
                return;
            }

            // show the value, then stop the last one
            const last = shown;
            shown =
                value === undefined
                    ? undefined
                    : {
                          value,
                          stop: actions.preview(setter(), element() ?? null, {
                              [properties.name]: value,
                          }),
                      };
            last?.stop?.();
        },
    };
}

/** Retain the value a person wrote last to the rows once the page takes no more changes. */
function useRetained(
    properties: Pick<ObjectPropertyProperties, "rows">,
    stored: Accessor<JsonValue | undefined>,
): {
    /** The value on its way to the row, else the row's. */
    readonly value: Accessor<JsonValue | undefined>;
    /** Show a value while its write runs, and write nothing on an ended page. */
    readonly write: (value: JsonValue | undefined, send: () => Promise<void>) => Promise<void>;
} {
    // follow the value written last, and the rows it is for
    const actions = useActions();
    const [last, setLast] = createSignal<
        { readonly rows: string; readonly value: JsonValue | undefined } | undefined
    >(undefined, { ownedWrite: true });
    const rows = () => properties.rows.map((row) => row.id).join(" ");

    return {
        value: () => {
            const written = last();

            return written?.rows === rows() ? written.value : stored();
        },
        write: async (value, send) => {
            // show the value
            const written = { rows: untrack(rows), value };
            setLast(written);
            if (actions.isEnded()) {
                return;
            }

            // show the row's value again once settled, unless the page ended or a later one shows
            await send();
            if (!actions.isEnded()) {
                setLast((latest) => (latest === written ? undefined : latest));
            }
        },
    };
}

/** Render the input of a property without a label, where its place says what it is. */
export function ObjectPropertyControl(properties: ObjectPropertyProperties): JSX.Element {
    return (
        <Show when={properties.object.setterInput(properties.name)}>
            {(input) => (
                <ObjectPropertyInput
                    {...properties}
                    input={input()}
                    isRequired={input().presence !== "optional"}
                    xstyle={styles.member}
                />
            )}
        </Show>
    );
}

/** The properties of one member of an object's structured property. */
export interface ObjectPropertyMemberProperties extends ObjectPropertyProperties {
    /** The member: a structure's, or one of the variant's present kind. */
    readonly member: string;
    /** The action that sets it by an input of its name, the field's own setter by default. */
    readonly action?: Action | undefined;
}

/** Render the input of one member of a structured property, nothing where an object lacks it. */
export function ObjectPropertyMember(properties: ObjectPropertyMemberProperties): JSX.Element {
    // set the field through its action
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const setter = useSetter(properties, element);
    const isSettable = useSettable(properties);
    const actions = useActions();
    const own = useAction(() =>
        properties.action === undefined
            ? undefined
            : { action: properties.action, element: element() ?? null },
    );

    // read the shared value, and the members of its structure or present kind
    const field = present(
        ObjectProperty.input(
            untrack(() => properties.object),
            untrack(() => properties.name),
        ),
        `the input of field '${untrack(() => properties.name)}'`,
    );
    const shared = createMemo(() =>
        Shared.of(
            properties.rows.map((row) => row[properties.name] ?? undefined),
            field.type,
        ),
    );
    const value = (): JsonObject => JsonValue.object(shared().value ?? {});
    const context = useActionContext();
    const member = createMemo((): ActionInput | undefined => {
        // take the members of the kind every object has
        const { type } = field;
        const members =
            type.kind === "struct"
                ? type.members
                : type.kind === "variant"
                  ? type.kinds.find((kind) => kind.value === value()[type.tag])?.members
                  : undefined;

        // leave out a member that one of the objects does not show
        const path = `${properties.name}.${properties.member}`;
        const isShown = properties.rows.every((row) =>
            ObjectAppearance.isShown(properties.object, path, row, context()),
        );

        return isShown ? members?.find(({ name }) => name === properties.member) : undefined;
    });

    // write the member as a diff of a patched field, else the field with it
    const changed = (next: JsonValue | undefined): JsonObject => {
        const isMerged = properties.object.fields[properties.name]?.patch !== undefined;

        return isMerged
            ? { [properties.member]: next ?? null }
            : { ...value(), [properties.member]: next ?? null };
    };

    // set the member by its own action, else write the field
    const retained = useRetained(properties, () => value()[properties.member]);
    const write = (next: JsonValue | undefined): Promise<void> => {
        const { action, member: name } = properties;

        return retained.write(next, () =>
            action === undefined
                ? setter.write(changed(next))
                : actions.apply(action, element() ?? null, { [name]: next ?? null }),
        );
    };

    return (
        <Show when={member()}>
            {(input) => (
                <span ref={setElement} {...style.attrs(styles.member)}>
                    <ValueField<JsonValue | undefined>
                        value={retained.value()}
                        readonly={actions.isEnded()}
                        mixed={memberOf(shared().mixed, properties.member)}
                        onValueChange={write}
                        disabled={
                            !isSettable() || (properties.action !== undefined && !own.isEnabled())
                        }
                        onHighlightChange={(next) => {
                            if (properties.action === undefined) {
                                setter.preview(next === undefined ? undefined : changed(next));
                            }
                        }}
                        aria-label={input().title(locale())}
                        icon={input().icon}
                        required
                    >
                        {(attributes) => <ValueInput {...attributes} type={input().type} />}
                    </ValueField>
                </span>
            )}
        </Show>
    );
}

/** Render an object's properties, one line each. */
export function ObjectPropertyLines(
    properties: Omit<ObjectPropertyProperties, "name"> & {
        /** Choose the shown fields by name, all by default. */
        readonly filter?: (name: string) => boolean;
    },
): JSX.Element {
    // show the fields every object meets the condition of
    const context = useActionContext();
    const names = (): readonly string[] =>
        properties.object.properties.filter(
            (name) =>
                properties.filter?.(name) !== false &&
                properties.rows.every((row) =>
                    ObjectAppearance.isShown(properties.object, name, row, context()),
                ),
        );

    // split the fields into lines, keyed by their fields
    const lines = createMemo(() => ObjectProperty.lines(properties.object, names()));

    // set the fields on the rows it shows
    const current = place(() =>
        Place.objects(properties.rows.map((row) => properties.object.reference(row.scope, row.id))),
    );

    return (
        <div ref={current} {...style.attrs(styles.lines)}>
            <For each={lines()} keyed={(line) => line.join(" ")}>
                {(line) => (
                    <ObjectPropertyLine
                        object={properties.object}
                        rows={properties.rows}
                        names={line()}
                    />
                )}
            </For>
        </div>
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
    // set neighbours side by side only while the person sets them
    const isSettable = useSettable({
        get object() {
            return properties.object;
        },
        get rows() {
            return properties.rows;
        },
        get name() {
            return present(properties.names[0], "a line's field");
        },
    });

    return (
        <Show
            when={properties.names.length > 1 && isSettable()}
            fallback={
                <For each={properties.names}>
                    {(name) => (
                        <ObjectProperty
                            object={properties.object}
                            rows={properties.rows}
                            name={name}
                        />
                    )}
                </For>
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

/** Read a row for the value all objects share, none where they differ. */
function sharedRow(properties: ObjectPropertyProperties): ObjectRow | undefined {
    const { object, name, rows } = properties;

    return Shared.isAlike(rows.map((row) => object.value(row, name))) ? rows[0] : undefined;
}

/** Render the value the objects share as it is, or that they differ. */
function ObjectPropertyText(properties: ObjectPropertyProperties): JSX.Element {
    // show one object's value where all share it, else that they differ
    const locale = useLocale();
    const field = () =>
        locale().render(
            present(
                properties.object.label(properties.name),
                `the label of field '${properties.name}'`,
            ),
        );
    const shown = () => sharedRow(properties);

    return (
        <span {...style.attrs(styles.shown)} title={field()}>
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
    );
}

/** Render a field's value: the pill that sets it, or the value the objects share as it is. */
function ObjectPropertyValue(properties: ObjectFieldProperties): JSX.Element {
    // read the values its input has from the rows
    const values = () => {
        const { object, name, rows } = properties;
        const input = object.setterInput(name, rows);

        return input === undefined
            ? undefined
            : object.setter(name).call?.values(
                  input,
                  rows.map((row) => JsonValue.object(row)),
                  object,
              );
    };

    // read the one object it refers to
    const reference = createMemo(
        () => {
            const input = properties.object.setterInput(properties.name);
            const row = sharedRow(properties);

            return row !== undefined && input?.type.kind === "object"
                ? ObjectReference.safeParse(properties.object.value(row, properties.name)).data
                : undefined;
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );

    return (
        <Show when={properties.isSettable} fallback={<ObjectPropertyText {...properties} />}>
            <ObjectPropertyItem>
                <ObjectPropertySelect
                    action={properties.object.setter(properties.name)}
                    values={values()}
                />
                <Show when={reference()}>
                    {(found) => <ObjectPropertyLink reference={found()} />}
                </Show>
            </ObjectPropertyItem>
        </Show>
    );
}

/** Render the button that opens the object a property refers to. */
function ObjectPropertyLink(properties: { readonly reference: ObjectReference }): JSX.Element {
    // read how the object is called, and its page through the frame
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.reference);
    const navigation = useContext(ObjectNavigationContext);
    const link = () => navigation?.link(properties.reference);

    return (
        <Show when={link()}>
            {(found) => (
                <ObjectPropertyItemActions>
                    <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={locale().render(
                            t.context("action")`Open ${argument("title")}`,
                            {
                                title: appearance()?.title ?? "",
                            },
                        )}
                        render={(attributes) => <a {...mergeProperties(attributes, found())} />}
                    >
                        <Icon icon="arrow-up-right" />
                    </Button>
                </ObjectPropertyItemActions>
            )}
        </Show>
    );
}

/** Render the pill that sets a property, with an icon where the value has one of its own. */
function ObjectPropertySelect(properties: {
    /** The action setting the property. */
    readonly action: Action;
    /** The values the shown rows have, followed from the action's objects by default. */
    readonly values?: readonly JsonValue[] | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <ActionSelect
            size="sm"
            action={properties.action}
            values={properties.values}
            placeholder={locale().render(t.context("action")`Set`)}
            xstyle={styles.value}
        />
    );
}

/** The properties of an object's custom properties. */
export interface ObjectCustomPropertiesProperties {
    /** The type whose properties it shows, set on the object its place gives. */
    readonly object: ObjectType;
    /** Choose the shown properties by key, all by default. */
    readonly filter?: (key: string) => boolean;
}

/** Render the properties people add to a type in the space, each label and pill setting it. */
export function ObjectCustomProperties(properties: ObjectCustomPropertiesProperties): JSX.Element {
    // follow the type's active properties in the space, by key
    const catalog = new LayoutCatalog(properties.object);
    const keyed = () =>
        Object.entries(catalog.active()).map(([name, field]) => ({
            key: Property.keyOf(name),
            field,
        }));
    const keys = () => keyed().map((each) => each.key);
    const kept = () => keyed().filter((each) => properties.filter?.(each.key) !== false);

    return (
        <Show when={kept().length > 0}>
            <ObjectPropertiesValues>
                <For each={kept()} keyed={(each) => each.key}>
                    {(each) => (
                        <ObjectCustomProperty
                            object={properties.object}
                            catalog={catalog}
                            key={each().key}
                            field={each().field}
                            keys={keys()}
                        />
                    )}
                </For>
            </ObjectPropertiesValues>
        </Show>
    );
}

/** Render one property people added: its name opening its menu, and its value. */
function ObjectCustomProperty(properties: {
    /** The type whose objects it sets. */
    readonly object: ObjectType;
    /** The type's layouts and properties in the space. */
    readonly catalog: LayoutCatalog;
    /** The property's key. */
    readonly key: string;
    /** The property's field. */
    readonly field: Field;
    /** The keys of the type's active properties, in order. */
    readonly keys: readonly string[];
}): JSX.Element {
    // start the property's own methods on it from its row, showing where they fail
    const locale = useLocale();
    const actions = useActions();
    let row: HTMLElement | undefined;
    const start = <Inputs extends ActionInputs>(
        action: Action<Inputs>,
        values: Partial<ValuesOf<Inputs>>,
    ) => {
        const { scope, id } = properties.catalog.property(properties.key);
        const element = present(row, `the row of property '${properties.key}'`);
        actions.start(action, element, {
            ...action.on([property.reference(scope, id)]),
            ...values,
        });
    };

    // add an option by its title, answering its key once the field has it
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const addOption = async (title: string): Promise<JsonValue | undefined> => {
        // run it on the property's row
        const { scope, id } = properties.catalog.property(properties.key);
        const element = present(row, `the row of property '${properties.key}'`);
        const action = property.action("addOption");
        try {
            const results = await actions.run(action, element, {
                ...action.on([property.reference(scope, id)]),
                title,
            });
            const [added] = results ?? [];
            if (added === undefined) {
                return undefined;
            }

            // wait for the option in the field, which the setter checks its value against
            const { key } = ADDED.parse(added);
            const isAdded = () => options().some((option) => option.key === key);
            await until(isAdded, { signal: closing.signal });

            return key;
        } catch (error) {
            actions.fail(ActionRegistry.change(action, { title }, null), error);

            return undefined;
        }
    };

    // move it after the property before its new place, none at the top
    const position = () => properties.keys.indexOf(properties.key);
    const shift = (offset: -1 | 1) => {
        const before = properties.keys[offset === -1 ? position() - 2 : position() + 1];
        const after = before === undefined ? null : properties.catalog.property(before).id;
        start(property.action("move"), { after });
    };

    // write a number's values in a format, keeping its other calls
    const reformat = (format: NumberFormat | null) => {
        const { field } = properties.catalog.property(properties.key);
        start(property.action("update"), { field: PropertyField.format(field, format) });
    };

    // list a select's options by key, the archived ones left out
    const options = () =>
        (properties.field.choices ?? []).flatMap((choice) =>
            choice.archivedAt === undefined
                ? [
                      {
                          key: schema.string().parse(choice.value),
                          choice: properties.field.choice(choice.value, locale()),
                      },
                  ]
                : [],
        );

    // move an option before the one after its new place, none at the end
    const shiftOption = (key: string, offset: -1 | 1) => {
        // read the option it then stands before
        const keys = options().map((option) => option.key);
        const index = keys.indexOf(key);
        const before = keys[offset === -1 ? index - 1 : index + 2] ?? null;
        start(property.action("moveOption"), { key, before });
    };

    // open the name for renaming once, as the property just added is this one
    const naming = useContext(NamingContext);
    const [isRenamed, setRenamed] = createSignal(false, { ownedWrite: true });
    let isOpened = false;
    createEffect(
        () => naming?.[0]() === properties.key,
        (isAdded) => {
            if (isAdded && !isOpened) {
                isOpened = true;
                setRenamed(true);
            }
        },
    );
    const name = () =>
        locale().render(present(properties.field.label, `property '${properties.key}'`));

    // build the property's setter once, as each read of a property runs its expression again
    const setter = createMemo(() =>
        properties.object.propertySetter(properties.key, properties.field),
    );
    const select = () => <ObjectPropertySelect action={setter()} />;

    return (
        <PropertyRow
            reference={(element) => {
                row = element;
            }}
            label={
                <Show
                    when={isRenamed()}
                    fallback={
                        <DropdownMenu>
                            {/* Name that opens the property's menu */}
                            <DropdownMenuTrigger
                                render={(attributes) => (
                                    <button
                                        {...mergeProperties(attributes, {
                                            type: "button" as const,
                                        })}
                                        {...style.attrs(styles.name)}
                                    />
                                )}
                            >
                                {name()}
                            </DropdownMenuTrigger>

                            <DropdownMenuContent align="start">
                                {/* Rename and move */}
                                <DropdownMenuItem onSelect={() => setRenamed(true)}>
                                    {locale().render(t.context("action")`Rename`)}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    disabled={position() === 0}
                                    onSelect={() => shift(-1)}
                                >
                                    {locale().render(t.context("action")`Move up`)}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    disabled={position() === properties.keys.length - 1}
                                    onSelect={() => shift(1)}
                                >
                                    {locale().render(t.context("action")`Move down`)}
                                </DropdownMenuItem>

                                {/* Format of a number */}
                                <Show when={properties.field.valueType.kind === "number"}>
                                    <ObjectPropertyFormat
                                        type={properties.field.valueType}
                                        onFormat={reformat}
                                    />
                                </Show>

                                {/* Options of a select, each with its look */}
                                <Show when={options().length > 0}>
                                    <DropdownMenuSeparator />
                                    <For each={options()}>
                                        {(option, index) => (
                                            <ObjectPropertyOption
                                                option={option.choice}
                                                isFirst={index() === 0}
                                                isLast={index() === options().length - 1}
                                                onChange={(look) =>
                                                    start(property.action("setOption"), {
                                                        key: option.key,
                                                        ...look,
                                                    })
                                                }
                                                onMove={(offset) => shiftOption(option.key, offset)}
                                                onArchive={() =>
                                                    start(property.action("archiveOption"), {
                                                        key: option.key,
                                                    })
                                                }
                                            />
                                        )}
                                    </For>
                                </Show>

                                {/* Archive */}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    onSelect={() => start(property.action("archive"), {})}
                                >
                                    {locale().render(property.action("archive").title)}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    }
                >
                    {/* Name being renamed */}
                    <Editable
                        required
                        defaultEdit
                        selectOnFocus
                        value={name()}
                        onEditChange={setRenamed}
                        onValueCommitted={(renamed) =>
                            start(property.action("update"), { name: renamed })
                        }
                    >
                        <EditableInput
                            aria-label={locale().capitalize(
                                locale().render(
                                    present(property.fields.name.label, "the name's label"),
                                ),
                            )}
                        />
                    </Editable>
                </Show>
            }
        >
            {/* Value, a select's search creating options */}
            <Show when={properties.field.choices !== undefined} fallback={select()}>
                <MenuChoiceCreate onCreate={(title) => addOption(title)}>
                    {select()}
                </MenuChoiceCreate>
            </Show>
        </PropertyRow>
    );
}

/** Render a number property's formats as a submenu, each with a sample it writes. */
function ObjectPropertyFormat(properties: {
    /** The number's value type, with its format. */
    readonly type: ValueType;
    /** Write the values in a format, plainly for none. */
    readonly onFormat: (format: NumberFormat | null) => void;
}): JSX.Element {
    // read the format's key, empty for a format the list lacks
    const locale = useLocale();
    const picked = () => {
        const written = JSON.stringify(
            properties.type.kind === "number" ? (properties.type.format ?? null) : null,
        );

        return (
            NUMBER_FORMATS.find((format) => JSON.stringify(format.format) === written)?.key ?? ""
        );
    };
    const pick = (key: string) => {
        const format = NUMBER_FORMATS.find((each) => each.key === key);
        properties.onFormat(present(format, `the format '${key}'`).format);
    };

    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                {locale().render(t.context("label")`Format`)}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
                <DropdownMenuRadioGroup value={picked()} onValueChange={pick}>
                    <For each={NUMBER_FORMATS}>
                        {(format) => (
                            <DropdownMenuRadioItem value={format.key}>
                                {locale().render(format.title)}
                                <span {...style.attrs(styles.sample)}>
                                    {locale().number(format.sample, format.format ?? undefined)}
                                </span>
                            </DropdownMenuRadioItem>
                        )}
                    </For>
                </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
}

/** Render sections of some objects, with one list of what a person can add to them. */
export function ObjectSectionList(properties: {
    /** The objects' type, none while it loads. */
    readonly object: ObjectType | undefined;
    /** The objects' rows. */
    readonly rows: readonly ObjectRow[];
    /** What the sections show, whose change places each anew. */
    readonly of: string;
    /** The sections. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow the properties of a type people add some to
    const catalog = createMemo(() => {
        const type = properties.object;

        return type?.has(customizable) === true ? new LayoutCatalog(type) : undefined;
    });

    // offer none beside an object that refuses changes
    const { clock } = useEnvironment();
    const isAdding = () =>
        catalog() !== undefined &&
        !properties.rows.some(
            (row) => properties.object?.lifecycle.isLocked(row, clock.now()) === true,
        );

    // add it where the action starts, named after its type until renamed
    const naming = createSignal<string | undefined>(undefined);
    const locale = useLocale();
    const handler = handle(addProperty, {
        isEnabled: isAdding,
        run: async ({ values }) => {
            // read the names taken, so the new one stands apart
            const own = present(untrack(catalog), "the properties of the type");
            const taken = Object.values(own.properties()).map((field) =>
                locale().render(present(field.label, "a property's name")),
            );

            // name it after its type, then add it
            const name = Property.name(values.type, taken, locale());
            const key = await own.addProperty(name, PropertyField.of(values.type)).predicted;

            // open its name to rename it
            naming[1](key);
        },
    });

    return (
        <NamingContext value={naming}>
            <div ref={handler} {...style.attrs(styles.adder)}>
                <PanelSectionList of={properties.of}>
                    {properties.children}

                    {/* New property, last in the list of what to add */}
                    <Show when={isAdding()}>
                        <PanelAddEnd>
                            <NewPropertyButton />
                        </PanelAddEnd>
                    </Show>
                </PanelSectionList>
            </div>
        </NamingContext>
    );
}

/** Render the button that adds a property to every object of the type. */
function NewPropertyButton(): JSX.Element {
    // follow whether the person may add one
    const locale = useLocale();
    const adder = useAction(() => ({
        action: property.action("create"),
        isFollowed: false,
    }));

    return (
        <Show when={adder.isPermitted() === true}>
            <ActionButton
                action={addProperty}
                icon="plus"
                variant="ghost"
                size="sm"
                xstyle={panelAdd.item}
            >
                {locale().render(t.context("action")`New property`)}
            </ActionButton>
        </Show>
    );
}

/** Render an option of a select as a submenu: its title, its color, moving and archiving it. */
function ObjectPropertyOption(properties: {
    /** The option. */
    readonly option: Choice;
    /** Whether it comes first, so it moves only down. */
    readonly isFirst: boolean;
    /** Whether it comes last, so it moves only up. */
    readonly isLast: boolean;
    /** Change its title or color. */
    readonly onChange: (look: { readonly title?: string; readonly color?: SwatchName }) => void;
    /** Move it up or down by one. */
    readonly onMove: (offset: -1 | 1) => void;
    /** Archive it. */
    readonly onArchive: () => void;
}): JSX.Element {
    // retitle it on Enter, unless empty
    const locale = useLocale();
    const retitle = (event: KeyboardEvent & { readonly currentTarget: HTMLInputElement }) => {
        const title = event.currentTarget.value.trim();
        if (event.key === "Enter" && title !== "") {
            event.preventDefault();
            properties.onChange({ title });
        }
    };

    return (
        <DropdownMenuSub>
            {/* Option as it shows */}
            <DropdownMenuSubTrigger>
                <DropdownMenuMedia>
                    <ChoiceIcon choice={properties.option} />
                </DropdownMenuMedia>
                {properties.option.title}
            </DropdownMenuSubTrigger>

            <DropdownMenuSubContent>
                {/* Title */}
                <div {...style.attrs(styles.optionTitle)}>
                    <Input
                        size="sm"
                        aria-label={locale().render(t.context("label")`Title`)}
                        value={properties.option.title}
                        onKeyDown={retitle}
                    />
                </div>
                <DropdownMenuSeparator />

                {/* Colors */}
                <DropdownMenuRadioGroup
                    value={properties.option.color}
                    onValueChange={(picked) =>
                        properties.onChange({ color: SwatchName.parse(picked) })
                    }
                >
                    <For each={HUES}>
                        {(hue) => (
                            <DropdownMenuRadioItem value={hue}>
                                <DropdownMenuMedia>
                                    <ChoiceIcon choice={{ value: hue, title: hue, color: hue }} />
                                </DropdownMenuMedia>
                                {locale().render(SwatchName.choices[hue].title)}
                            </DropdownMenuRadioItem>
                        )}
                    </For>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />

                {/* Move and archive */}
                <DropdownMenuItem
                    disabled={properties.isFirst}
                    onSelect={() => properties.onMove(-1)}
                >
                    {locale().render(t.context("action")`Move up`)}
                </DropdownMenuItem>
                <DropdownMenuItem
                    disabled={properties.isLast}
                    onSelect={() => properties.onMove(1)}
                >
                    {locale().render(t.context("action")`Move down`)}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={properties.onArchive}>
                    {locale().render(t.context("action")`Archive`)}
                </DropdownMenuItem>
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
}

/** Render a property's label beside its value, in the columns of its group. */
function PropertyRow(properties: {
    /** Take the row's element. */
    readonly reference?: (element: HTMLElement) => void;
    /** The icon that stands for the label in a card. */
    readonly icon?: IconName | undefined;
    /** The label. */
    readonly label: JSX.Element;
    /** The value. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <ObjectPropertyRow reference={properties.reference}>
            <ObjectPropertyLabel icon={properties.icon}>{properties.label}</ObjectPropertyLabel>
            {properties.children}
        </ObjectPropertyRow>
    );
}

/** Render a line of a group of properties: its label, then its value. */
export function ObjectPropertyRow(properties: {
    /** Take the row's element. */
    readonly reference?: ((element: HTMLElement) => void) | undefined;
    /** The label, then the value. */
    readonly children: JSX.Element;
}): JSX.Element {
    const reference = untrack(() => properties.reference);

    return (
        <div
            ref={(element) => reference?.(element)}
            data-slot="object-property"
            {...style.attrs(styles.property)}
        >
            {properties.children}
        </div>
    );
}

/** Render a line of a property's value, with its buttons at the end. */
export function ObjectPropertyItem(properties: {
    /** The object the line shows, none for a plain value. */
    readonly reference?: ObjectReference | undefined;
    /** The value, then its buttons. */
    readonly children: JSX.Element;
}): JSX.Element {
    // place the line at its object, for its menu
    const reference = () => properties.reference;
    const path = () => {
        const shown = reference();

        return shown === undefined ? undefined : ObjectPath.of(shown);
    };
    const isObject = untrack(reference) !== undefined;
    const placed = place(() => Place.current(present(reference(), "the object of the line")));

    return (
        <div
            ref={isObject ? placed : undefined}
            {...{ [ObjectPath.attribute]: path() }}
            data-slot="object-property-item"
            {...style.attrs(styles.item, linkRowMarker)}
        >
            {properties.children}
        </div>
    );
}

/** Render the buttons at the end of a line, shown while a person points at it. */
export function ObjectPropertyItemActions(properties: {
    /** The buttons. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div
            data-slot="object-property-item-actions"
            data-edge="end"
            {...style.attrs(styles.actions)}
        >
            {properties.children}
        </div>
    );
}

/** Render the label of a line of a group of properties. */
export function ObjectPropertyLabel(properties: {
    /** The icon that stands for the label in a card. */
    readonly icon?: IconName | undefined;
    /** The label. */
    readonly children: JSX.Element;
}): JSX.Element {
    const isBrief = useIsBrief();

    return (
        <Show
            when={isBrief ? properties.icon : undefined}
            fallback={<span {...style.attrs(styles.label)}>{properties.children}</span>}
        >
            {(shown) => (
                <span {...style.attrs(styles.label, styles.labelIcon)}>
                    <Icon icon={shown()} />
                    <VisuallyHidden>{properties.children}</VisuallyHidden>
                </span>
            )}
        </Show>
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
