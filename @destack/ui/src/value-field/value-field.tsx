import type { Search } from "@destack/db";
import { type NumberFormat, t } from "@destack/locale";
import type { IconName } from "@destack/icon/name";
import { ActionInput, type ActionType, Choice, ValueType } from "@destack/object";
import { canonicalize, type JsonValue, PlainDate, SchemaReference } from "@destack/schema";
import * as style from "@destack/style";
import {
    createSignal,
    flush,
    For,
    Show,
    type JSX,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { useSchemaInputs } from "./inputs.tsx";
import { ListInput } from "./list.tsx";
import { StructInput, VariantInput } from "./structure.tsx";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
} from "../combobox/index.ts";
import { DateField } from "../date-field/index.ts";
import { DateTimeField } from "../date-time-field/index.ts";
import {
    Field,
    FieldAction,
    FieldDescription,
    FieldHeader,
    type FieldOrientation,
    useFieldSize,
} from "../field/field.tsx";
import { Input } from "../input/index.ts";
import { Icon } from "@destack/ui/icon";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { NumberInput } from "./dimension.tsx";
import { ValueSet } from "./group.tsx";
import { ChoiceInput, type InputProperties, keyOf } from "./input.tsx";
import {
    ValueHeadingContext,
    ValueMarkContext,
    ValueLabel,
    ValueMixed,
    ValueReset,
    type ValueState,
} from "./state.tsx";
import { ValueLineContext } from "./line.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The styles of inputs of values. */
const styles = style.create({
    frame: {
        display: "contents",
    },
});

/** The kinds of values a person gives. */
export type ValueKind = ActionType["kind"];

/** The properties of the input of a value of a kind, such as an action's input. */
export interface ValueInputProperties<Type extends ActionType = ActionType> extends InputProperties<
    JsonValue | undefined
> {
    /** What it takes. */
    readonly type: Type;
    /** The choices a person picks from, none for what they type. */
    readonly choices?: readonly Choice[] | undefined;
    /** Find the choices of what a person types, which are then not narrowed here. */
    readonly onSearch?: ((text: string) => void) | undefined;
    /** The search that narrows a block input's content. */
    readonly search?: Search | undefined;
}

/** The mark of a value that several objects edited at once hold differently. */
export const MIXED: unique symbol = Symbol("mixed");

/** Read the value several objects share: the one all hold, none where none does, else mixed. */
export function sharedValue(
    values: readonly (JsonValue | undefined)[],
): JsonValue | undefined | typeof MIXED {
    // compare each value's canonical JSON with the first's
    const keys = values.map((value) => (value === undefined ? "" : canonicalize(value)));

    return keys.every((key) => key === keys[0]) ? values[0] : MIXED;
}

/** How a value's input lays out: one control under a label, or a set under a legend. */
export type ValueLayout = "control" | "fieldset";

/** The properties of a value's field: its label, where its value stands, and its input. */
export interface ValueFieldProperties<Value> {
    /** The value: one given, none to leave the inherited one in force, or mixed across objects. */
    readonly value: Value | undefined | typeof MIXED;
    /** The value in force while none is given, such as a declared default, none for none. */
    readonly inherited?: Value | undefined;
    /** Handle the value changing, undefined to give it back to the one in force. */
    readonly onValueChange: (value: Value) => void;
    /** Give the value back to the one in force, none where it stays given. */
    readonly onReset?: (() => void) | undefined;
    /** What it is called, shown above or beside it. */
    readonly label?: string | undefined;
    /** What it is called where no label shows, such as a part of another value. */
    readonly "aria-label"?: string | undefined;
    /** The icon beside the label, none for none. */
    readonly icon?: IconName | undefined;
    /** One sentence on what it takes, below the field, or on its label in a dense panel. */
    readonly description?: string | undefined;
    /** Whether the label sits above the field or beside it, above by default. */
    readonly orientation?: FieldOrientation | undefined;
    /** How the input lays out, one control by default. */
    readonly layout?: ValueLayout | undefined;
    /** Whether a form needs a value. */
    readonly required?: boolean | undefined;
    /** Whether it takes no input. */
    readonly disabled?: boolean | undefined;
    /** Render the input of the value. */
    readonly children: (input: InputProperties<Value>) => JSX.Element;
}

/** Render a value's field: its label, state and input, or a mark of mixed values. */
export function ValueField<Value>(properties: ValueFieldProperties<Value>): JSX.Element {
    // read where the value stands, and show the value given, else the one in force
    const isFieldset = untrack(() => properties.layout === "fieldset");
    const fieldSize = useFieldSize();
    const state = (): ValueState =>
        properties.value === MIXED ? "mixed" : properties.value === undefined ? "unset" : "set";
    const shown = (): Value | undefined => {
        const { value } = properties;

        return value === MIXED || value === undefined ? properties.inherited : value;
    };
    const name = (): string => properties.label ?? properties["aria-label"] ?? "";

    // mark the input with the icon, and with the title inside a line, where no label shows
    const isInLine = useContext(ValueLineContext);
    const mark = {
        get icon() {
            return properties.icon;
        },
        get title() {
            return isInLine ? name() : undefined;
        },
    };

    // edit mixed values from a press on their mark, focus in the input, until a value is given
    const [isEditing, setEditing] = createSignal(false);
    const give = (value: Value): void => {
        setEditing(false);
        properties.onValueChange(value);
    };
    let frame: HTMLElement | undefined;
    const edit = (): void => {
        setEditing(true);
        flush();
        frame?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    };

    // offer to give a given value back to the one in force
    const reset = (
        <Show when={state() !== "unset" && properties.onReset}>
            {(onReset) => (
                <ValueReset
                    label={name()}
                    disabled={properties.disabled}
                    onReset={() => {
                        setEditing(false);
                        onReset()();
                    }}
                />
            )}
        </Show>
    );

    // give the state and reset to the legend of a set, none to a part without a label
    const heading = untrack(() => properties.label) === undefined ? null : { state, reset };

    // show the input, or the mark of mixed values until a person edits them, inside the field's context
    const input = (): JSX.Element => (
        <div ref={(element) => (frame = element)} {...style.attrs(styles.frame)}>
            <Show
                when={state() === "mixed" && !isEditing()}
                fallback={properties.children({
                    get value() {
                        return shown();
                    },
                    onValueChange: give,
                    get label() {
                        return isFieldset ? properties.label : undefined;
                    },
                    get "aria-label"() {
                        // label the input itself where no label shows
                        if (isInLine) {
                            return name();
                        }
                        // label it by the field's own label, else as asked
                        else {
                            return properties.label === undefined
                                ? properties["aria-label"]
                                : undefined;
                        }
                    },
                    get required() {
                        return properties.required;
                    },
                    get disabled() {
                        return properties.disabled;
                    },
                })}
            >
                <ValueMixed
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    onEdit={edit}
                />
            </Show>
        </div>
    );

    return (
        <ValueMarkContext value={mark}>
            <Show
                when={properties.label !== undefined && !isFieldset && !isInLine}
                fallback={
                    // a set draws its legend with the state, as a part without a label shows none
                    <ValueHeadingContext value={heading}>
                        <Show
                            when={isFieldset && state() === "mixed" && !isEditing()}
                            fallback={input()}
                        >
                            <ValueSet label={properties.label}>{input()}</ValueSet>
                        </Show>
                    </ValueHeadingContext>
                }
            >
                {/* A control under its label, or beside it */}
                <Field data-state={state()} orientation={properties.orientation ?? "vertical"}>
                    {/* Label, state and reset */}
                    <FieldHeader>
                        <ValueLabel
                            label={name()}
                            icon={properties.icon}
                            description={fieldSize === "sm" ? properties.description : undefined}
                            state={state()}
                        />
                        <FieldAction>{reset}</FieldAction>
                    </FieldHeader>

                    {/* Input, then its description in a roomy form */}
                    {input()}
                    <Show when={fieldSize === "default" && properties.description}>
                        {(said) => <FieldDescription>{said()}</FieldDescription>}
                    </Show>
                </Field>
            </Show>
        </ValueMarkContext>
    );
}

/** Render the input of a value by its kind. */
export function ValueInput(properties: ValueInputProperties): JSX.Element {
    // choose among an app's listed choices, or else the type's active choices and the value
    const locale = useLocale();
    const type = untrack(() => properties.type);
    const listed = (): readonly Choice[] =>
        properties.choices ??
        (properties.type.kind === "choice"
            ? properties.type.choices
                  .filter((each) => Choice.isOffered(each, properties.value))
                  .map((each) => Choice.of(each, locale()))
            : []);
    const isListed = (): boolean =>
        (properties.choices ?? []).length > 0 &&
        !FOUND.has(type.kind) &&
        ActionInput.item(type) === undefined;

    return (
        <Show when={isListed()} fallback={<KindInput {...properties} choices={listed()} />}>
            <ChoiceInput {...properties} choices={listed()} />
        </Show>
    );
}

/** Render the input of a value by its kind, with its choices. */
function KindInput(
    properties: ValueInputProperties & { readonly choices: readonly Choice[] },
): JSX.Element {
    // narrow what it takes to its kind
    const type = untrack(() => properties.type);
    switch (type.kind) {
        case "text":
            return <TextInput {...properties} />;
        case "message":
            // NOTE #Incomplete: a message takes any JSON until messages get their own input
            return <SchemaValueInput {...properties} type={ValueType.any} />;
        case "number":
        case "duration":
            return <NumberValueInput {...properties} type={type} />;
        case "boolean":
            return <BooleanInput {...properties} />;
        case "time":
            return <InstantInput {...properties} />;
        case "date":
            return <DateInput {...properties} />;
        case "choice":
            return <ChoiceInput {...properties} choices={properties.choices} />;
        case "person":
        case "object":
            return <FoundInput {...properties} />;
        case "json":
            return <SchemaValueInput {...properties} type={type} />;
        case "struct":
            return <StructInput {...properties} type={type} />;
        case "variant":
            return <VariantInput {...properties} type={type} />;
    }
}

/** Render a JSON value with its schema's input or a list input. */
function SchemaValueInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "json" }>>,
): JSX.Element {
    // read the named schema's input, the list item input, and the members of an unnamed object
    const type = untrack(() => properties.type);
    const input = useSchemaInputs().find(type);
    const item = ActionInput.item(type);
    const structure = ActionInput.structure(type);

    // take the input of its named schema, such as an icon's
    if (input !== undefined) {
        return input.render(properties);
    }
    // take the list input, and the input of an unnamed object's members or kinds
    else if (item !== undefined) {
        return <ListInput {...properties} item={item} />;
    } else if (structure !== undefined) {
        return structure.kind === "struct" ? (
            <StructInput {...properties} type={structure} />
        ) : (
            <VariantInput {...properties} type={structure} />
        );
    }
    // refuse other shapes
    else {
        const name = SchemaReference.root(type.schema) ?? JSON.stringify(type.schema);
        throw new TypeError(`a value of schema '${name}' has no input`);
    }
}

/** Render the input of a text. */
function TextInput(properties: ValueInputProperties): JSX.Element {
    return (
        <Input
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            required={properties.required}
            disabled={properties.disabled}
            value={typeof properties.value === "string" ? properties.value : ""}
            onInput={({ currentTarget }) =>
                properties.onValueChange(
                    currentTarget.value === "" ? undefined : currentTarget.value,
                )
            }
        />
    );
}

/** Render the input of a yes or no. */
function BooleanInput(properties: ValueInputProperties): JSX.Element {
    // key the two values as choices are keyed, and read the panel's size
    const locale = useLocale();
    const fieldSize = useFieldSize();
    const choose = (key: string): void => properties.onValueChange(key === keyOf(true));

    return (
        <Show
            when={fieldSize === "sm"}
            fallback={
                <Switch
                    aria-label={properties["aria-label"]}
                    aria-describedby={properties["aria-describedby"]}
                    checked={properties.value === true}
                    disabled={properties.disabled}
                    onCheckedChange={(isOn) => properties.onValueChange(isOn)}
                />
            }
        >
            {/* Off and on as segments filling the column, as a dense panel's other choices */}
            <ToggleGroup
                variant="segmented"
                size={fieldSize}
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                disabled={properties.disabled === true}
                value={keyOf(properties.value)}
                disallowEmptySelection
                onValueChange={choose}
            >
                <ToggleGroupItem value={keyOf(false)}>
                    {locale().render(t.context("option")`Off`)}
                </ToggleGroupItem>
                <ToggleGroupItem value={keyOf(true)}>
                    {locale().render(t.context("option")`On`)}
                </ToggleGroupItem>
            </ToggleGroup>
        </Show>
    );
}

/** Render the input of an instant. */
function InstantInput(properties: ValueInputProperties): JSX.Element {
    return (
        <DateTimeField
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            value={typeof properties.value === "number" ? properties.value : undefined}
            required={properties.required}
            disabled={properties.disabled}
            onValueChange={(value) => properties.onValueChange(value)}
        />
    );
}

/** Render the input of a calendar date. */
function DateInput(properties: ValueInputProperties): JSX.Element {
    return (
        <DateField
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            value={PlainDate.safeParse(properties.value).data}
            required={properties.required}
            disabled={properties.disabled}
            onValueChange={(value) => properties.onValueChange(value)}
        />
    );
}

/** Render the input of a person or an object, found by typing. */
function FoundInput(properties: ValueInputProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Combobox
            value={properties.value === undefined ? undefined : keyOf(properties.value)}
            onValueChange={(key: string | undefined) =>
                properties.onValueChange(valueOf(properties, key))
            }
            {...(properties.onSearch === undefined ? {} : { filter: null })}
            onInputValueChange={(text) => properties.onSearch?.(text)}
        >
            <ComboboxInput
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                required={properties.required}
                disabled={properties.disabled}
                placeholder={locale().render(t.context("label")`Choose…`)}
            />
            <ComboboxContent>
                <ComboboxEmpty>{locale().render(t.context("title")`No results.`)}</ComboboxEmpty>
                <For each={properties.choices ?? []}>
                    {(choice) => (
                        <ComboboxItem value={keyOf(choice.value)} textValue={choice.title}>
                            <ChoiceIcon choice={choice} />
                            {choice.title}
                        </ComboboxItem>
                    )}
                </For>
            </ComboboxContent>
        </Combobox>
    );
}

/** Render the input of a number or a duration behind a mark that a pointer drags to scrub it. */
export function NumberValueInput(
    properties: ValueInputProperties<
        Extract<ActionType, { readonly kind: "number" } | { readonly kind: "duration" }>
    >,
): JSX.Element {
    // mark it by its field's icon, else its title, else by the arrows that drag it
    const mark = useContext(ValueMarkContext);

    // count a duration in its unit, as any number
    const numbers = () =>
        properties.type.kind === "number" ? properties.type : { kind: "number" as const };

    return (
        <NumberInput
            {...properties}
            value={typeof properties.value === "number" ? properties.value : undefined}
            min={numbers().minimum}
            max={numbers().maximum}
            step={numbers().step}
            format={formatOf(numbers())}
        >
            <NumberFieldPrefix>
                <Show when={mark?.icon} fallback={mark?.title ?? <Icon icon="arrow-left-right" />}>
                    {(icon) => <Icon icon={icon()} />}
                </Show>
            </NumberFieldPrefix>
            <NumberFieldInput />
        </NumberInput>
    );
}

/** Read how a number is written, whole ones without a decimal separator. */
function formatOf({ format, step }: ActionType & { readonly kind: "number" }): NumberFormat {
    return {
        ...(step === 1 && format?.style === undefined ? { maximumFractionDigits: 0 } : {}),
        ...format,
    };
}

/** Read the value of the choice a key is of, undefined for none. */
function valueOf(properties: ValueInputProperties, key: string | undefined): JsonValue | undefined {
    return properties.choices?.find((choice) => keyOf(choice.value) === key)?.value;
}

/** The kinds a person finds by typing, however many there are. */
const FOUND: ReadonlySet<ValueKind> = new Set<ValueKind>(["person", "object"]);
