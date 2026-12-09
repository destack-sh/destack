import arrowsLeftRightIcon from "@destack/icon/phosphor/arrows-left-right";
import { type NumberFormat, t } from "@destack/locale";
import type { IconName } from "@destack/icon/name";
import { type ActionValue, Choice, TextList } from "@destack/object";
import { canonicalize, type JsonValue, SchemaReference, PlainDate, schema } from "@destack/schema";
import { TagField, TagFieldInput, TagFieldList } from "../tag-field/index.ts";
import * as style from "@destack/style";
import { font } from "@destack/theme/tokens.stylex";
import { createSignal, flush, For, Show, type JSX, omit, untrack, useLocale } from "@destack/view";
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
import { Textarea } from "../textarea/index.ts";
import { NumberInput } from "./dimension.tsx";
import { FileInput } from "./file.tsx";
import { GlyphInput } from "./glyph.tsx";
import { ValueSet } from "./group.tsx";
import { ChoiceInput, type InputProperties, keyOf } from "./input.tsx";
import {
    ValueHeadingContext,
    ValueLabel,
    ValueMixed,
    ValueReset,
    type ValueState,
} from "./state.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The styles of inputs of values. */
const styles = style.create({
    frame: {
        display: "contents",
    },
    code: {
        fontFamily: font.code,
    },
});

/** The kinds of values a person gives. */
export type ValueKind = ActionValue["kind"];

/** The properties of the input of a value of a kind, such as an action's input. */
export interface ValueInputProperties<
    Type extends ActionValue = ActionValue,
> extends InputProperties<JsonValue | undefined> {
    /** What it takes. */
    readonly type: Type;
    /** The choices a person picks from, none for what they type. */
    readonly choices?: readonly Choice[] | undefined;
    /** Find the choices of what a person types, which are then not narrowed here. */
    readonly onSearch?: ((text: string) => void) | undefined;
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
                        return properties.label === undefined
                            ? properties["aria-label"]
                            : undefined;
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
        <Show
            when={properties.label !== undefined && !isFieldset}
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
    );
}

/** Render the input of a value by its kind, JSON as text. */
export function ValueInput(properties: ValueInputProperties): JSX.Element {
    // choose among what an app lists, whatever kind it is of, else among the type's active ones
    const locale = useLocale();
    const type = untrack(() => properties.type);
    const held = untrack(() => properties.value);
    const listed = (): readonly Choice[] =>
        properties.choices ??
        (properties.type.kind === "choice"
            ? properties.type.choices
                  .filter((each) => Choice.isOffered(each, held))
                  .map((each) => Choice.of(each, locale))
            : []);
    const isListed = untrack(() => (properties.choices ?? []).length > 0);
    if (isListed && !FOUND.has(type.kind)) {
        return <ChoiceInput {...properties} choices={listed()} />;
    }

    // narrow what it takes to its kind
    switch (type.kind) {
        case "text":
            return <TextInput {...properties} />;
        case "number":
            return (
                <NumberInput
                    {...properties}
                    value={typeof properties.value === "number" ? properties.value : undefined}
                    min={type.minimum}
                    max={type.maximum}
                    step={type.step}
                    format={formatOf(type)}
                >
                    <NumberFieldPrefix>
                        <Icon icon={arrowsLeftRightIcon} />
                    </NumberFieldPrefix>
                    <NumberFieldInput />
                </NumberInput>
            );
        case "boolean":
            return <BooleanInput {...properties} />;
        case "time":
            return <InstantInput {...properties} />;
        case "date":
            return <DateInput {...properties} />;
        case "choice":
            return <ChoiceInput {...properties} choices={listed()} />;
        case "person":
        case "object":
            return <FoundInput {...properties} />;
        case "json":
            return <NamedInput {...properties} schema={SchemaReference.root(type.schema)} />;
    }
}

/** Render the input of a named schema, such as an icon's or a file's, JSON as text for the rest. */
function NamedInput(
    properties: ValueInputProperties & { readonly schema: string | null },
): JSX.Element {
    const rest = omit(properties, "schema");

    return properties.schema === "object.icon" || properties.schema === "object.chosen-icon" ? (
        <GlyphInput {...rest} />
    ) : properties.schema === "object.file" ? (
        <FileInput {...rest} />
    ) : properties.schema === "object.text-list" ? (
        <TextListInput {...rest} />
    ) : (
        <JsonText {...rest} />
    );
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
    return (
        <Switch
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            checked={properties.value === true}
            disabled={properties.disabled}
            onCheckedChange={(isOn) => properties.onValueChange(isOn)}
        />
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
                placeholder={locale.render(t.context("label")`Choose…`)}
            />
            <ComboboxContent>
                <ComboboxEmpty>{locale.render(t.context("title")`No results.`)}</ComboboxEmpty>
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

/** Render a list of texts as tags a person adds and removes. */
function TextListInput(properties: ValueInputProperties): JSX.Element {
    // read the texts it has, none before the first
    const texts = () => (properties.value === undefined ? [] : TextList.parse(properties.value));

    return (
        <TagField
            aria-label={properties["aria-label"]}
            value={texts()}
            onValueChange={(value) => properties.onValueChange([...value])}
        >
            <TagFieldList />
            <TagFieldInput aria-label={properties["aria-label"]} disabled={properties.disabled} />
        </TagField>
    );
}

/** Render JSON as text, kept while it is typed and given once it parses. */
function JsonText(properties: ValueInputProperties): JSX.Element {
    // show the text typed while it is of the value, else the value's own
    const [typed, setTyped] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const shown = (): string => {
        const text = typed();
        const { value } = properties;

        return text !== undefined && keyOf(readJson(text).value) === keyOf(value)
            ? text
            : value === undefined
              ? ""
              : JSON.stringify(value, null, 2);
    };
    const type = ({ currentTarget }: { readonly currentTarget: HTMLTextAreaElement }): void => {
        // mark text that is no JSON, and give nothing for it
        const { value } = currentTarget;
        const read = readJson(value);
        setTyped(value);
        currentTarget.setCustomValidity(read.error);
        properties.onValueChange(read.value);
    };

    return (
        <Textarea
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            required={properties.required}
            disabled={properties.disabled}
            spellcheck="false"
            xstyle={styles.code}
            value={shown()}
            onInput={type}
        />
    );
}

/** Read how a number is written, whole ones without a decimal separator. */
function formatOf({ format, step }: ActionValue & { readonly kind: "number" }): NumberFormat {
    return {
        ...(step === 1 && format?.style === undefined ? { maximumFractionDigits: 0 } : {}),
        ...format,
    };
}

/** Read the value of the choice a key is of, undefined for none. */
function valueOf(properties: ValueInputProperties, key: string | undefined): JsonValue | undefined {
    return properties.choices?.find((choice) => keyOf(choice.value) === key)?.value;
}

/** Read text as JSON, with what is wrong about text that is none. */
function readJson(text: string): {
    readonly value: JsonValue | undefined;
    readonly error: string;
} {
    // take empty text as none
    if (text.trim() === "") {
        return { value: undefined, error: "" };
    }
    try {
        return { value: schema.json().parse(JSON.parse(text)), error: "" };
    } catch (error) {
        return { value: undefined, error: error instanceof Error ? error.message : String(error) };
    }
}

/** The kinds a person finds by typing, however many there are. */
const FOUND: ReadonlySet<ValueKind> = new Set<ValueKind>(["person", "object"]);
