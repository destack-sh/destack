import { t } from "@destack/locale";
import { type ActionInput, type ActionType, Choice } from "@destack/object";
import { type JsonObject, JsonValue, present } from "@destack/schema";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Field, FieldAction, FieldGroup, FieldHeader } from "../field/field.tsx";
import { ValueSet } from "./group.tsx";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { ValueLine } from "./line.tsx";
import { useValueHeading, ValueLabel } from "./state.tsx";
import { useSchemaInputs } from "./inputs.tsx";
import { useFieldSize, useFieldState } from "../field/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { ChoiceSelect, keyOf, type Mixed, SEGMENTS } from "./input.tsx";
import { ValueField, ValueInput, type ValueInputProperties } from "./value-field.tsx";

/** The most titled kinds in a dense panel: three of 75 pixels fill its 236 pixel column. */
const DENSE_SEGMENTS = 3;

/** Render the input of a struct: each member's input under its title. */
export function StructInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "struct" }>>,
): JSX.Element {
    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <MembersInput
                members={properties.type.members}
                value={objectOf(properties.value)}
                mixed={properties.mixed}
                disabled={properties.disabled}
                readonly={properties.readonly}
                onValueChange={properties.onValueChange}
            />
        </ValueSet>
    );
}

/** Render the input of a variant: its kind, then the inputs of that kind's members. */
export function VariantInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "variant" }>>,
): JSX.Element {
    // read the kind given, and start another kind without members
    const locale = useLocale();
    const value = (): JsonObject => objectOf(properties.value);
    const kind = () =>
        properties.type.kinds.find((each) => each.value === value()[properties.type.tag]);
    // name the kind by the field's label where the variant has no name of its own
    const field = useFieldState();
    const isFieldNamed = () =>
        properties.label === undefined && properties["aria-label"] === undefined;
    const choose = (next: JsonValue | undefined): void =>
        properties.onValueChange(next === undefined ? undefined : { [properties.type.tag]: next });

    // set the kind beside the label in a dense panel, in place of a legend above it
    const isDense = useFieldSize() === "sm";
    const heading = useValueHeading();
    const rowLabel = () => (isDense ? properties.label : undefined);
    const picker = () => (
        <KindInput
            aria-label={
                properties.label === undefined
                    ? properties["aria-label"]
                    : locale().render(t.context("label")`Kind`)
            }
            aria-labelledby={isFieldNamed() ? field?.labelId : undefined}
            kinds={properties.type.kinds.map((each) => Choice.of(each, locale()))}
            value={kind()?.value}
            isMixed={properties.mixed === true}
            disabled={properties.disabled === true || properties.readonly === true}
            onValueChange={choose}
        />
    );

    return (
        <ValueSet
            label={isDense ? undefined : properties.label}
            aria-label={rowLabel() ?? properties["aria-label"]}
        >
            {/* Kind */}
            <Show when={rowLabel()} fallback={<FieldGroup columns={1}>{picker()}</FieldGroup>}>
                {(label) => (
                    <Field orientation="horizontal" data-state={heading?.state()}>
                        <FieldHeader>
                            <ValueLabel
                                label={label()}
                                icon={undefined}
                                description={undefined}
                                state={heading?.state() ?? "set"}
                            />
                            <FieldAction>{heading?.reset}</FieldAction>
                        </FieldHeader>
                        {picker()}
                    </Field>
                )}
            </Show>

            {/* Its members, where the kind has any */}
            <Show when={kind()?.members.length === 0 ? undefined : kind()}>
                {(chosen) => (
                    <MembersInput
                        members={chosen().members}
                        value={value()}
                        mixed={properties.mixed}
                        disabled={properties.disabled}
                        readonly={properties.readonly}
                        onValueChange={properties.onValueChange}
                    />
                )}
            </Show>
        </ValueSet>
    );
}

/** Render the kind of a variant: a few side by side by icon and title, more in a select. */
function KindInput(properties: {
    /** The picker's name: the variant's own, or a kind within a set's legend. */
    readonly "aria-label": string | undefined;
    /** The id of the field's label naming the picker, where the variant has no name of its own. */
    readonly "aria-labelledby": string | undefined;
    /** The kinds, as choices. */
    readonly kinds: readonly Choice[];
    /** The kind given, none while none is. */
    readonly value: JsonValue | undefined;
    /** Whether the objects it edits are of different kinds. */
    readonly isMixed: boolean;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle another kind being chosen. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the size of the fields around
    const fieldSize = useFieldSize();

    // find a kind by its key
    const choose = (key: string): void =>
        properties.onValueChange(properties.kinds.find((each) => keyOf(each.value) === key)?.value);

    return (
        <Show
            when={properties.kinds.length <= (fieldSize === "sm" ? DENSE_SEGMENTS : SEGMENTS)}
            fallback={
                <ChoiceSelect
                    aria-label={properties["aria-label"]}
                    aria-labelledby={properties["aria-labelledby"]}
                    required
                    disabled={properties.disabled}
                    choices={properties.kinds}
                    value={properties.value}
                    mixed={properties.isMixed}
                    onValueChange={properties.onValueChange}
                />
            }
        >
            <ToggleGroup
                variant="segmented"
                size={fieldSize}
                aria-label={properties["aria-label"]}
                disabled={properties.disabled === true}
                value={keyOf(properties.value)}
                disallowEmptySelection
                onValueChange={choose}
            >
                <For each={properties.kinds}>
                    {(kind) => (
                        <ToggleGroupItem value={keyOf(kind.value)}>
                            <ChoiceIcon choice={kind} />
                            {kind.title}
                        </ToggleGroupItem>
                    )}
                </For>
            </ToggleGroup>
        </Show>
    );
}

/** Render a field per member, each changing its own key of the object. */
function MembersInput(properties: {
    /** The members, each an input of its own. */
    readonly members: readonly ActionInput[];
    /** The object the members are keys of. */
    readonly value: JsonObject;
    /** Where the values of the objects it edits differ. */
    readonly mixed: Mixed;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Whether a person reads the values and does not change them. */
    readonly readonly: boolean | undefined;
    /** Handle the object changing. */
    readonly onValueChange: (value: JsonObject) => void;
}): JSX.Element {
    // show the members people set by hand, keeping the hidden ones in the value
    const shown = (): readonly ActionInput[] =>
        properties.members.filter((member) => !member.isHidden);

    // set a member's key, or take it out to give none
    const change = (name: string, next: JsonValue | undefined): void => {
        const { [name]: _previous, ...rest } = properties.value;
        properties.onValueChange(next === undefined ? rest : { ...rest, [name]: next });
    };

    // pair neighbouring small values in a line, each marked by its icon, else its name
    const lines = () => ValueLine.split(shown(), (member) => member.type);

    return (
        <FieldGroup>
            <For each={lines()} keyed={(line) => line.map((member) => member.name).join(" ")}>
                {(line) => (
                    <Show
                        when={line().length > 1}
                        fallback={
                            <MemberInput
                                member={present(line()[0], "a line's member")}
                                value={properties.value}
                                mixed={properties.mixed}
                                disabled={properties.disabled}
                                readonly={properties.readonly}
                                change={change}
                            />
                        }
                    >
                        <ValueLine>
                            <For each={line()} keyed={(member) => member.name}>
                                {(member) => (
                                    <MemberInput
                                        member={member()}
                                        value={properties.value}
                                        mixed={properties.mixed}
                                        disabled={properties.disabled}
                                        readonly={properties.readonly}
                                        change={change}
                                    />
                                )}
                            </For>
                        </ValueLine>
                    </Show>
                )}
            </For>
        </FieldGroup>
    );
}

/** The properties of one member's input. */
interface MemberProperties {
    /** The member. */
    readonly member: ActionInput;
    /** The object the member is a key of. */
    readonly value: JsonObject;
    /** Where the values of the objects it edits differ. */
    readonly mixed: Mixed;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Whether a person reads the values and does not change them. */
    readonly readonly: boolean | undefined;
    /** Set the member's key, or take it out to give none. */
    readonly change: (name: string, next: JsonValue | undefined) => void;
}

/** Render a member's input under its label. */
function MemberInput(properties: MemberProperties): JSX.Element {
    // head members of its own by its label in a dense panel, and set other tall inputs below it
    const locale = useLocale();
    const inputs = useSchemaInputs();
    const isDense = useFieldSize() === "sm";
    const isMembers = () =>
        properties.member.type.kind === "struct" || properties.member.type.kind === "variant";
    const isTall = () => inputs.placement(properties.member.type) !== "inline";

    return (
        <ValueField<JsonValue | undefined>
            label={properties.member.title(locale())}
            icon={properties.member.icon}
            layout={isDense && isMembers() ? "fieldset" : "control"}
            orientation={isDense && !isTall() ? "horizontal" : "vertical"}
            value={properties.value[properties.member.name] ?? undefined}
            mixed={memberOf(properties.mixed, properties.member.name)}
            inherited={properties.member.default}
            onValueChange={(next) => properties.change(properties.member.name, next)}
            onReset={
                properties.member.presence === "required"
                    ? undefined
                    : () => properties.change(properties.member.name, undefined)
            }
            required={properties.member.presence === "required"}
            disabled={properties.disabled}
            readonly={properties.readonly}
        >
            {(field) => <ValueInput {...field} type={properties.member.type} />}
        </ValueField>
    );
}

/** Read where a member's values differ: everywhere where the whole differs, else by its name. */
export function memberOf(mixed: Mixed, name: string): Mixed {
    return typeof mixed === "boolean" ? mixed : (mixed[name] ?? false);
}

/** Read a value as an object of members, an empty one while none is given. */
function objectOf(value: JsonValue | undefined): JsonObject {
    return value !== undefined && JsonValue.isObject(value) ? value : {};
}
