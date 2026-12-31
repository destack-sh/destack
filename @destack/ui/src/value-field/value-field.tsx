import type { Search } from "@destack/db";
import { type NumberFormat } from "@destack/locale";
import type { IconName } from "@destack/icon";
import { ActionInput, type ActionType, Choice, TimeUnit, ValueType } from "@destack/object";
import {
    canonicalize,
    Duration,
    type JsonObject,
    JsonValue,
    PlainDate,
    SchemaReference,
} from "@destack/schema";
import {
    type FormField,
    createMemo,
    createSignal,
    Show,
    type JSX,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { useSchemaInputs } from "./inputs.tsx";
import { ListInput } from "./list.tsx";
import { PeriodInput } from "./period.tsx";
import { StructInput, VariantInput } from "./structure.tsx";
import { LinkInput } from "./link.tsx";
import { PlainText } from "./plain.tsx";
import { RichTextInput } from "./rich.tsx";
import { DatePicker, DatePickerContent } from "../date-picker/index.ts";
import { DateTimePicker } from "../date-time-picker/index.ts";
import {
    Field,
    FieldAction,
    FieldDescription,
    FieldError,
    FieldHeader,
    type FieldOrientation,
    useFieldSize,
} from "../field/field.tsx";
import { Icon } from "@destack/ui/icon";
import { Switch } from "../switch/index.ts";
import { NumberInput } from "./dimension.tsx";
import { ChoiceInput, type InputProperties, type Mixed, mixedOf } from "./input.tsx";
import {
    ValueHeadingContext,
    ValueMarkContext,
    ValueLabel,
    ValueReset,
    type ValueState,
} from "./state.tsx";
import { ValueLineContext } from "./line.tsx";
import { FoundInput } from "./found.tsx";
import { ObjectValueInput } from "./object.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";
import { LanguageInput } from "./language.tsx";
import { TimeZoneInput } from "./zone.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../input-group/index.ts";
import { Hint } from "../tooltip/index.ts";

/** The duration an empty input shows as its example: `1h 30m`. */
const DURATION_EXAMPLE = 90 * 60 * 1000;

/** The kinds of values a person gives. */
export type ValueKind = ActionType["kind"];

/** The types of values a calendar picks: a day, or an instant on a day. */
export type CalendarType = Extract<ActionType, { readonly kind: "date" | "time" }>;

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

/** The value several objects share, and where their values differ. */
export class Shared {
    /** The value all share, a struct's or variant's shared members only, none where none is. */
    readonly value: JsonValue | undefined;
    /** Where the values differ. */
    readonly mixed: Mixed;

    /** Create a shared value and where the values differ. */
    constructor(value: JsonValue | undefined, mixed: Mixed) {
        this.value = value;
        this.mixed = mixed;
    }

    /** Report whether values are alike, none counting as one. */
    static isAlike(values: readonly (JsonValue | undefined)[]): boolean {
        const keys = values.map((value) => (value === undefined ? "" : canonicalize(value)));

        return keys.every((key) => key === keys[0]);
    }

    /** Read the value several objects share, a struct and a variant of one kind by member. */
    static of(values: readonly (JsonValue | undefined)[], type: ActionType): Shared {
        // share alike values whole
        if (Shared.isAlike(values)) {
            return new Shared(values[0], false);
        }

        // share structs and same-kind variants by member
        const structure = type.kind === "json" ? ActionInput.structure(type) : type;
        const objects = values.flatMap((value) =>
            value !== undefined && JsonValue.isObject(value) ? [value] : [],
        );
        const tag = structure?.kind === "variant" ? structure.tag : undefined;
        const kind = tag === undefined ? undefined : objects[0]?.[tag];
        const isOneKind = tag === undefined || objects.every((object) => object[tag] === kind);
        const isStructured = objects.length === values.length && isOneKind;
        let members: readonly ActionInput[] | undefined;
        // take a struct's members
        if (isStructured && structure?.kind === "struct") {
            members = structure.members;
        }
        // take the shared kind's members of a variant
        else if (isStructured && structure?.kind === "variant") {
            members = structure.kinds.find((each) => each.value === kind)?.members;
        }

        // differ in whole without members to share
        if (members === undefined) {
            return new Shared(undefined, true);
        }

        // share each member by its type
        const shared = members.map((member) => {
            const each = Shared.of(
                objects.map((object) => object[member.name]),
                member.type,
            );

            return { name: member.name, value: each.value, mixed: each.mixed };
        });

        // read the shared members
        const given: [string, JsonValue][] = shared.flatMap((each) =>
            each.value === undefined ? [] : [[each.name, each.value]],
        );
        const value: JsonObject = Object.fromEntries(
            tag === undefined || kind === undefined ? given : [[tag, kind], ...given],
        );
        const mixed: Mixed = Object.fromEntries(
            shared.flatMap((each): [string, Mixed][] =>
                each.mixed === false ? [] : [[each.name, each.mixed]],
            ),
        );

        return new Shared(value, mixed);
    }
}

/** How a value's input lays out: one control under a label, or a set under a legend. */
export type ValueLayout = "control" | "fieldset";

/** The properties of a value's field: its label, where its value stands, and its input. */
export interface ValueFieldProperties<Value> {
    /** The value: one given, none to leave the inherited one in force. */
    readonly value: Value | undefined;
    /** Where the values of the objects it edits differ, false where they agree. */
    readonly mixed: Mixed;
    /** The value in force while none is given, such as a declared default, none for none. */
    readonly inherited?: Value | undefined;
    /** Handle the value changing, undefined to give it back to the one in force. */
    readonly onValueChange: (value: Value) => unknown;
    /** Report the highlighted or dragged value, undefined without one. */
    readonly onHighlightChange?: ((value: Value | undefined) => void) | undefined;
    /** Give the value back to the one in force, none where it stays given. */
    readonly onReset?: (() => void) | undefined;
    /** What it is called, shown above or beside it. */
    readonly label?: string | undefined;
    /** What it is called where no label shows, such as a part of another value. */
    readonly "aria-label"?: string | undefined;
    /** The icon beside the label, or inside the input in a dense panel, none for none. */
    readonly icon?: IconName | undefined;
    /** One sentence on what it takes, below the field, or on its label in a dense panel. */
    readonly description?: string | undefined;
    /** Whether the label sits above the field or beside it, by the size of fields by default. */
    readonly orientation?: FieldOrientation | undefined;
    /** How the input lays out, one control by default. */
    readonly layout?: ValueLayout | undefined;
    /** Whether a form needs a value. */
    readonly required?: boolean | undefined;
    /** Whether it takes no input. */
    readonly disabled?: boolean | undefined;
    /** Whether a person reads the value and does not change it. */
    readonly readonly?: boolean | undefined;
    /** The value of a form it edits, whose refusal shows below, none outside a form. */
    readonly field?: FormField<unknown> | undefined;
    /** Render the input of the value. */
    readonly children: (input: InputProperties<Value>) => JSX.Element;
}

/** Render a value's field: its label, state and input. */
export function ValueField<Value>(properties: ValueFieldProperties<Value>): JSX.Element {
    // read where the value stands, and show the value given, else the one in force
    const isFieldset = untrack(() => properties.layout === "fieldset");
    const fieldSize = useFieldSize();
    const state = (): ValueState =>
        properties.mixed !== false ? "mixed" : properties.value === undefined ? "unset" : "set";
    const shown = (): Value | undefined =>
        properties.mixed === true ? undefined : (properties.value ?? properties.inherited);
    const name = (): string => properties.label ?? properties["aria-label"] ?? "";

    // mark the input with the icon, and with the title inside a line, where no label shows
    const line = useContext(ValueLineContext);
    const isInLine = line !== null;
    const mark = {
        get icon() {
            return properties.icon;
        },
        get title() {
            return line === "letter" ? name().slice(0, 1) : isInLine ? name() : undefined;
        },
        get hint() {
            return line === "letter" ? name() : undefined;
        },
    };

    // offer to give a given value back to the one in force
    const reset = (
        <Show when={state() !== "unset" && properties.onReset}>
            {(onReset) => (
                <ValueReset
                    label={name()}
                    disabled={properties.disabled === true || properties.readonly === true}
                    onReset={() => onReset()()}
                />
            )}
        </Show>
    );

    // give the state and reset to the legend of a set, none to a part without a label
    const heading = untrack(() => properties.label) === undefined ? null : { state, reset };

    // show the input inside the field's context
    const input = (): JSX.Element =>
        properties.children({
            get value() {
                return shown();
            },
            get mixed() {
                return properties.mixed;
            },
            onValueChange: (value) => properties.onValueChange(value),
            onHighlightChange: (value) => properties.onHighlightChange?.(value),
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
                    return properties.label === undefined ? properties["aria-label"] : undefined;
                }
            },
            get required() {
                return properties.required;
            },
            get disabled() {
                return properties.disabled;
            },
            get readonly() {
                return properties.readonly;
            },
        });

    return (
        <ValueMarkContext value={mark}>
            <Show
                when={properties.label !== undefined && !isFieldset && !isInLine}
                fallback={
                    // a set draws its legend with the state, as a part without a label shows none
                    <ValueHeadingContext value={heading}>{input()}</ValueHeadingContext>
                }
            >
                {/* A control under its label, or beside it */}
                <Field
                    data-state={state()}
                    field={properties.field}
                    orientation={
                        properties.orientation ?? (fieldSize === "sm" ? "horizontal" : "vertical")
                    }
                >
                    {/* Label, state and reset */}
                    <FieldHeader>
                        <ValueLabel
                            label={name()}
                            icon={fieldSize === "sm" ? undefined : properties.icon}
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
                    <Show when={properties.field}>
                        <FieldError />
                    </Show>
                </Field>
            </Show>
        </ValueMarkContext>
    );
}

/** Render a day or an instant above presets and a calendar, inside a popover or a submenu. */
export function ValueCalendar(properties: {
    /** The value's type, a date or a time. */
    readonly type: CalendarType;
    /** The name of the typed field. */
    readonly "aria-label": string;
    /** The value, none before one is given. */
    readonly value: JsonValue | undefined;
    /** Handle a typed value. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
    /** Handle a picked or cleared value, which ends the picking. */
    readonly onPick: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // read an instant as epoch milliseconds
    const instant = () => (typeof properties.value === "number" ? properties.value : undefined);

    return (
        <Show
            when={properties.type.kind === "date"}
            fallback={
                <DatePickerContent
                    granularity="minute"
                    aria-label={properties["aria-label"]}
                    value={instant()}
                    onValueChange={properties.onValueChange}
                    onPick={properties.onPick}
                />
            }
        >
            <DatePickerContent
                granularity="day"
                aria-label={properties["aria-label"]}
                value={PlainDate.safeParse(properties.value).data}
                onValueChange={properties.onValueChange}
                onPick={properties.onPick}
            />
        </Show>
    );
}

/** Report whether a calendar picks values of a type: a date or a time. */
export function isCalendarType(type: ActionType): type is CalendarType {
    return type.kind === "date" || type.kind === "time";
}

/** Render the input of a value by its kind. */
export function ValueInput(properties: ValueInputProperties): JSX.Element {
    // choose among an app's listed choices, or else the type's active choices and the value
    const locale = useLocale();
    const type = untrack(() => properties.type);
    const options = createMemo(() =>
        type.kind === "choice"
            ? type.choices.map((each) => ({ each, choice: Choice.of(each, locale()) }))
            : [],
    );
    const listed = (): readonly Choice[] =>
        properties.choices ??
        options()
            .filter(({ each }) => Choice.isOffered(each, properties.value))
            .map(({ choice }) => choice);
    const isListed = (): boolean =>
        (properties.choices ?? []).length > 0 &&
        !FOUND.has(type.kind) &&
        ActionInput.item(type) === undefined;

    // disable what a person picks while readonly
    const isTyped = TYPED.has(type.kind) || (type.kind === "variant" && type.times === undefined);
    const isDisabled = (): boolean =>
        properties.disabled === true || (properties.readonly === true && (isListed() || !isTyped));

    return (
        <Show
            when={isListed()}
            fallback={<KindInput {...properties} choices={listed()} disabled={isDisabled()} />}
        >
            <ChoiceInput {...properties} choices={listed()} disabled={isDisabled()} />
        </Show>
    );
}

/** The names of fields, as a value of JSON takes them. */
const FIELD_NAMES = {
    kind: "json",
    schema: { type: "array", items: { type: "string" } },
} as const;

/** Render the input of a value by its kind, with its choices. */
function KindInput(
    properties: ValueInputProperties & { readonly choices: readonly Choice[] },
): JSX.Element {
    // narrow what it takes to its kind
    const type = untrack(() => properties.type);
    switch (type.kind) {
        case "text":
            return type.form === "spans" ? (
                <RichTextInput {...properties} type={type} />
            ) : (
                <TextInput {...properties} />
            );
        case "language":
            return <LanguageInput {...properties} />;
        case "zone":
            return <TimeZoneInput {...properties} />;
        case "message":
            // NOTE #Incomplete: a message takes any JSON until messages get their own input
            return <SchemaValueInput {...properties} type={ValueType.any} />;
        case "number":
            return <NumberValueInput {...properties} type={type} />;
        case "duration":
            return <DurationValueInput {...properties} type={type} />;
        case "url":
        case "email":
        case "phone":
            return (
                <LinkInput
                    {...properties}
                    kind={type.kind}
                    value={typeof properties.value === "string" ? properties.value : undefined}
                />
            );
        case "boolean":
            return <BooleanInput {...properties} />;
        case "time":
            return <InstantInput {...properties} />;
        case "date":
            return <DateInput {...properties} />;
        case "choice":
            return <ChoiceInput {...properties} choices={properties.choices} />;
        case "person":
            return <FoundInput {...properties} />;
        case "object":
            return <ObjectValueInput {...properties} type={type} />;
        case "json":
            return <SchemaValueInput {...properties} type={type} />;
        case "fields":
            return <SchemaValueInput {...properties} type={FIELD_NAMES} />;
        case "struct":
            // follow the members it shows, which a condition may add or leave out
            return (
                <StructInput
                    {...properties}
                    type={properties.type.kind === "struct" ? properties.type : type}
                />
            );
        case "variant":
            return type.times === undefined ? (
                <VariantInput {...properties} type={type} />
            ) : (
                <PeriodInput {...properties} type={type} times={type.times} />
            );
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
    const locale = useLocale();

    return (
        <PlainText
            icon={ValueType.icon(properties.type)}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            required={properties.required}
            disabled={properties.disabled}
            readonly={properties.readonly}
            placeholder={mixedOf(properties.mixed, locale)}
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
    return (
        <Switch
            size={useFieldSize()}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            checked={properties.value === true}
            disabled={properties.disabled}
            onCheckedChange={(isOn) => properties.onValueChange(isOn)}
        />
    );
}

/** Render the input of an instant, typed or picked on a calendar. */
function InstantInput(properties: ValueInputProperties): JSX.Element {
    return (
        <DateTimePicker
            aria-label={properties["aria-label"]}
            value={typeof properties.value === "number" ? properties.value : undefined}
            required={properties.required}
            disabled={properties.disabled}
            onValueChange={(value) => properties.onValueChange(value)}
        />
    );
}

/** Render the input of a calendar date, typed or picked on a calendar. */
function DateInput(properties: ValueInputProperties): JSX.Element {
    return (
        <DatePicker
            aria-label={properties["aria-label"]}
            selected={PlainDate.safeParse(properties.value).data}
            required={properties.required}
            disabled={properties.disabled}
            onSelect={(value) => properties.onValueChange(value)}
        />
    );
}

/** Render the input of a number behind a mark that a pointer drags to scrub it. */
export function NumberValueInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "number" }>>,
): JSX.Element {
    // mark it by its field's icon, else its title, else by the arrows that drag it
    const mark = useContext(ValueMarkContext);

    return (
        <NumberInput
            {...properties}
            value={typeof properties.value === "number" ? properties.value : undefined}
            min={properties.type.minimum}
            max={properties.type.maximum}
            step={properties.type.step}
            format={formatOf(properties.type)}
        >
            <Hint text={mark?.hint}>
                {(attributes) => (
                    <NumberFieldPrefix {...attributes}>
                        <Show
                            when={mark?.icon}
                            fallback={mark?.title ?? <Icon icon="arrow-left-right" />}
                        >
                            {(icon) => <Icon icon={icon()} />}
                        </Show>
                    </NumberFieldPrefix>
                )}
            </Hint>
            <NumberFieldInput />
        </NumberInput>
    );
}

/** Render the text input of a duration, such as `1h 30m`. */
export function DurationValueInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "duration" }>>,
): JSX.Element {
    // show the localized duration, or the draft while typing
    const locale = useLocale();
    const mark = useContext(ValueMarkContext);
    const text = () =>
        typeof properties.value === "number"
            ? locale().duration(TimeUnit.milliseconds(properties.value, properties.type.unit))
            : "";
    const [draft, setDraft] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    // read text as a count of the field's unit, refusing negative lengths
    const read = (typed: string) => {
        const duration = Duration.read(typed);
        if (duration === undefined || Duration.sign(duration) < 0) {
            return undefined;
        }

        return Math.round(TimeUnit.count(Duration.milliseconds(duration), properties.type.unit));
    };

    // send each valid duration while typing
    const type = (typed: string) => {
        setDraft(typed);
        const count = read(typed);
        if (count !== undefined) {
            properties.onValueChange(count);
        }
    };
    const isInvalid = () => {
        const typed = draft();

        return typed !== undefined && typed.trim() !== "" && read(typed) === undefined;
    };

    // show the value again on Enter or blur, unless invalid
    const finish = () => {
        if (!isInvalid()) {
            setDraft(undefined);
        }
    };

    return (
        <InputGroup>
            <InputGroupAddon align="inline-start">
                <Show when={mark?.icon} fallback={mark?.title ?? <Icon icon="hourglass" />}>
                    {(icon) => <Icon icon={icon()} />}
                </Show>
            </InputGroupAddon>
            <InputGroupInput
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                aria-invalid={isInvalid() ? "true" : undefined}
                placeholder={
                    mixedOf(properties.mixed, locale) ?? locale().duration(DURATION_EXAMPLE)
                }
                disabled={properties.disabled}
                readonly={properties.readonly}
                value={draft() ?? text()}
                onInput={(event) => type(event.currentTarget.value)}
                onKeyDown={(event) => event.key === "Enter" && finish()}
                onBlur={finish}
            />
        </InputGroup>
    );
}

/** Read how a number is written, whole ones without a decimal separator. */
function formatOf({ format, step }: ActionType & { readonly kind: "number" }): NumberFormat {
    return {
        ...(step === 1 && format?.style === undefined ? { maximumFractionDigits: 0 } : {}),
        ...format,
    };
}

/** The kinds a person finds by typing, however many there are. */
const FOUND: ReadonlySet<ValueKind> = new Set<ValueKind>(["person", "object"]);

/** The kinds whose input shows a readonly value itself, a struct in each member's input. */
const TYPED: ReadonlySet<ValueKind> = new Set<ValueKind>([
    "text",
    "number",
    "duration",
    "url",
    "email",
    "phone",
    "struct",
]);
