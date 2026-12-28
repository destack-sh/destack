import { type Message, type NumberFormat, t } from "@destack/locale";
import {
    type Action,
    type ActionInput,
    type ActionInputs,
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
    type ValueType,
} from "@destack/object";
import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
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
    place,
    onCleanup,
    until,
    untrack,
    Show,
    useActionContext,
    useActions,
    useAction,
    useEnvironment,
    useContext,
    useLocale,
    useSetting,
} from "@destack/view";
import { sections } from "@destack/view/setting";
import { ActionSelect } from "../action/index.ts";
import { Autocomplete } from "../autocomplete/index.ts";
import { Button } from "../button/index.ts";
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
import { sheet } from "../field/sheet.stylex.ts";
import { MenuActionInput } from "../action/index.ts";
import { MenuChoiceCreate } from "../menu/index.ts";
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleIndicator,
    CollapsibleTrigger,
} from "../collapsible/index.ts";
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
    ValueLineContext,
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
        gap: space[2],
    },
    // set an action beside the title at the end, such as adding one
    heading: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        // stay a line tall, an action in it standing over both edges
        height: "1lh",
    },
    title: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // set the labels and values in the columns of a property sheet, as one grid every line shares
    values: {
        display: "grid",
        gridTemplateColumns: sheet.columns,
        alignItems: "center",
        columnGap: space[3],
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
    // set the label on the first line of a taller value
    label: {
        display: "grid",
        alignItems: "center",
        justifyItems: "start",
        alignSelf: "start",
        minWidth: 0,
        minHeight: size[2],
        color: color.mutedForeground,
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
    // set a structure as a section across the row, with a line between it and a row above
    section: {
        gridColumn: "1 / -1",
        marginBlockStart: { default: space[2], ":first-child": 0 },
        paddingBlockStart: { default: space[2], ":first-child": 0 },
        borderBlockStartWidth: { default: stroke.border, ":first-child": 0 },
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

/** The property a group last added, whose name opens to rename it. */
interface Added {
    /** The property's key, none before one is added. */
    readonly key: () => string | undefined;
    /** Take the key of the property just added. */
    readonly set: (key: string) => void;
}

/** The property its group last added. */
const AddedContext = createContext<Added | undefined>(undefined);

/** The properties of a part of an object's properties, its native element's attributes included. */
export type ObjectPropertiesElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a group of an object's properties, labelled by its title. */
export function ObjectProperties(properties: ObjectPropertiesElementProperties): JSX.Element {
    // follow the property it adds
    const id = createUniqueId();
    const [key, set] = createSignal<string | undefined>(undefined);
    const added: Added = { key, set: (next) => set(next) };

    return (
        <TitleContext value={id}>
            <AddedContext value={added}>
                {renderElement(
                    "section",
                    "object-properties",
                    properties,
                    [text.sm, styles.group],
                    {
                        "aria-labelledby": id,
                    },
                )}
            </AddedContext>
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
    return renderElement("h3", "object-properties-title", properties, [text.xs, styles.title], {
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
    /** The type whose field it shows. */
    readonly object: ObjectType;
    /** The objects, one or several set together. */
    readonly rows: readonly ObjectRow[];
    /** The field's name. */
    readonly name: string;
}

/** Render a field's label and value, unless nobody sets it and no object has one. */
export function ObjectProperty(properties: ObjectPropertyProperties): JSX.Element {
    const isShown = () =>
        properties.object.isSettable(properties.name, properties.rows) ||
        properties.rows.some((row) => (row[properties.name] ?? null) !== null);

    return (
        <Show when={isShown()}>
            <ObjectPropertyField {...properties} />
        </Show>
    );
}

/** Render a field's label and value: its input, its pill, or the plain value. */
function ObjectPropertyField(properties: ObjectPropertyProperties): JSX.Element {
    // read the field's input, and how it lies to its label
    const label = () => <ObjectFieldLabel object={properties.object} name={properties.name} />;
    const input = () =>
        properties.object.isSettable(properties.name, properties.rows)
            ? ObjectProperty.input(properties.object, properties.name)
            : undefined;
    const inputs = useSchemaInputs();
    const isVariant = () => input()?.type.kind === "variant";
    const isBlock = () => {
        const given = input();

        return given !== undefined && !isVariant() && inputs.placement(given.type) !== "inline";
    };

    return (
        <Show
            when={isBlock() && input()}
            fallback={
                <Show
                    when={isVariant() && input()}
                    fallback={
                        <PropertyRow label={label()}>
                            <Show when={input()} fallback={<ObjectPropertyValue {...properties} />}>
                                {(inline) => (
                                    <ObjectPropertyInput {...properties} input={inline()} />
                                )}
                            </Show>
                        </PropertyRow>
                    }
                >
                    {/* A variant, whose kind sits beside its label */}
                    {(variant) => (
                        <div data-slot="object-property" {...style.attrs(styles.variant)}>
                            <ObjectPropertyInput {...properties} input={variant()} />
                        </div>
                    )}
                </Show>
            }
        >
            {/* A structure, under its label */}
            {(block) => (
                <ObjectPropertySection {...properties} label={label()}>
                    <ObjectPropertyInput {...properties} input={block()} />
                </ObjectPropertySection>
            )}
        </Show>
    );
}

/** Split fields into lines: neighbouring small values in pairs, every other field alone. */
ObjectProperty.lines = (object: ObjectType, names: readonly string[]): string[][] =>
    ValueLine.split(names, (name) => ObjectProperty.input(object, name)?.type);

/** Read a field's inline input, for values a pill does not set, such as numbers and structures. */
ObjectProperty.input = (object: ObjectType, name: string): ActionInput | undefined => {
    const input = object.setterInput(name);

    // set a boolean in place too where its values have their own titles, as locked and unlocked
    return input !== undefined &&
        (INLINE_KINDS.has(input.type.kind) || ChoiceInput.isBoolean(input.type))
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
            properties.rows.map((row) => row[properties.name] ?? undefined),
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

        return setter.write(written);
    };

    // head a variant by its label, beside its kind
    const isVariant = () => properties.input.type.kind === "variant";

    return (
        <span ref={setElement} {...style.attrs(properties.xstyle ?? styles.input)}>
            <ValueField<JsonValue | undefined>
                value={shared().value}
                mixed={shared().mixed}
                onValueChange={set}
                onHighlightChange={(value) => setter.preview(value)}
                label={isVariant() ? properties.input.title(locale()) : undefined}
                layout={isVariant() ? "fieldset" : "control"}
                aria-label={properties.input.title(locale())}
                icon={properties.input.icon}
            >
                {(input) => <ValueInput {...input} type={type()} />}
            </ValueField>
        </span>
    );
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

/** Render the input of a property without a label, where its place says what it is. */
export function ObjectPropertyControl(properties: ObjectPropertyProperties): JSX.Element {
    return (
        <Show when={ObjectProperty.input(properties.object, properties.name)}>
            {(input) => (
                <ValueLineContext value={true}>
                    <ObjectPropertyInput {...properties} input={input()} xstyle={styles.member} />
                </ValueLineContext>
            )}
        </Show>
    );
}

/** The properties of one member of an object's structured property. */
export interface ObjectPropertyMemberProperties extends ObjectPropertyProperties {
    /** The member: a structure's, or one of the variant's present kind. */
    readonly member: string;
}

/** Render the input of one member of a structured property, nothing where an object lacks it. */
export function ObjectPropertyMember(properties: ObjectPropertyMemberProperties): JSX.Element {
    // set the field through its action
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const setter = useSetter(properties, element);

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

    return (
        <Show when={member()}>
            {(input) => (
                <span ref={setElement} {...style.attrs(styles.member)}>
                    <ValueField<JsonValue | undefined>
                        value={value()[properties.member]}
                        mixed={memberOf(shared().mixed, properties.member)}
                        onValueChange={(next) => setter.write(changed(next))}
                        onHighlightChange={(next) =>
                            setter.preview(next === undefined ? undefined : changed(next))
                        }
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
    const field = () =>
        locale().render(
            present(
                properties.object.label(properties.name),
                `the label of field '${properties.name}'`,
            ),
        );
    const shown = () => {
        const values = properties.rows.map((row) => row[properties.name] ?? undefined);

        return Shared.isAlike(values) ? properties.rows[0] : undefined;
    };

    return (
        <Show
            when={properties.object.isSettable(properties.name, properties.rows)}
            fallback={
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
            }
        >
            <ObjectPropertySelect action={properties.object.setter(properties.name)} />
        </Show>
    );
}

/** Render the pill that sets a property, its value's icon in line with the values around. */
function ObjectPropertySelect(properties: {
    /** The action setting the property. */
    readonly action: Action;
}): JSX.Element {
    const locale = useLocale();

    return (
        <ActionSelect
            size="sm"
            action={properties.action}
            placeholder={locale().render(t.context("action")`Set`)}
            icon={properties.action.icon}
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
    const added = useContext(AddedContext);
    const [isRenamed, setRenamed] = createSignal(false, { ownedWrite: true });
    let isOpened = false;
    createEffect(
        () => added?.key() === properties.key,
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

/** The properties of the button adding a property. */
export interface ObjectPropertyAddProperties {
    /** The type the property goes on. */
    readonly object: ObjectType;
}

/** Render the menu adding a property to a type in the space, by the type people pick. */
export function ObjectPropertyAdd(properties: ObjectPropertyAddProperties): JSX.Element {
    // add the property where the menu stands, named after its type until renamed
    const catalog = new LayoutCatalog(properties.object);
    const locale = useLocale();
    const added = useContext(AddedContext);
    const adder = useAction(() => ({
        action: property.action("create"),
        isFollowed: false,
    }));
    const adding = handle(addProperty, {
        run: async ({ values }) => {
            // read the names taken, so the new one stands apart
            const taken = Object.values(catalog.properties()).map((field) =>
                locale().render(present(field.label, "a property's name")),
            );

            // name it after its type, then add it
            const name = Property.name(values.type, taken, locale());
            const key = await catalog.addProperty(name, PropertyField.of(values.type)).predicted;

            // open its name to rename it
            added?.set(key);
        },
    });

    return (
        <Show when={adder.isPermitted()}>
            <Autocomplete filter={null}>
                <DropdownMenu>
                    {/* Button that opens the types */}
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...mergeProperties(attributes, {
                                    variant: "quiet" as const,
                                    "data-action": addProperty.name,
                                    ref: adding,
                                })}
                            />
                        )}
                    >
                        <Icon icon="list-plus" />
                        {locale().render(addProperty.title)}
                    </DropdownMenuTrigger>

                    {/* Types to pick from */}
                    <DropdownMenuContent align="start">
                        <MenuActionInput action={addProperty} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </Autocomplete>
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
