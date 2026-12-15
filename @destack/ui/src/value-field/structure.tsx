import { t } from "@destack/locale";
import { type ActionInput, type ActionType, Choice } from "@destack/object";
import { type JsonObject, JsonValue } from "@destack/schema";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { ValueSet } from "./group.tsx";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { useFieldSize } from "../field/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { ChoiceInput, keyOf, SEGMENTS } from "./input.tsx";
import {
    NumberValueInput,
    ValueField,
    ValueInput,
    type ValueInputProperties,
} from "./value-field.tsx";

/** Render the input of a struct: each member's input under its title. */
export function StructInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "struct" }>>,
): JSX.Element {
    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <MembersInput
                members={properties.type.members}
                value={objectOf(properties.value)}
                disabled={properties.disabled}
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
    const choose = (next: JsonValue | undefined): void =>
        properties.onValueChange(next === undefined ? undefined : { [properties.type.tag]: next });

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            {/* Kind */}
            <FieldGroup columns={1}>
                <KindInput
                    kinds={properties.type.kinds.map((each) => Choice.of(each, locale()))}
                    value={kind()?.value}
                    disabled={properties.disabled}
                    onValueChange={choose}
                />
            </FieldGroup>

            {/* Its members */}
            <Show when={kind()}>
                {(chosen) => (
                    <MembersInput
                        members={chosen().members}
                        value={value()}
                        disabled={properties.disabled}
                        onValueChange={properties.onValueChange}
                    />
                )}
            </Show>
        </ValueSet>
    );
}

/** Render the kind of a variant: a few side by side by icon and title, more in a select. */
function KindInput(properties: {
    /** The kinds, as choices. */
    readonly kinds: readonly Choice[];
    /** The kind given, none while none is. */
    readonly value: JsonValue | undefined;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle another kind being chosen. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // name the picker, and find a kind by its key
    const locale = useLocale();
    const label = (): string => locale().render(t.context("label")`Kind`);
    const choose = (key: string): void =>
        properties.onValueChange(properties.kinds.find((each) => keyOf(each.value) === key)?.value);

    return (
        <Show
            when={properties.kinds.length <= SEGMENTS}
            fallback={
                <ChoiceInput
                    aria-label={label()}
                    required
                    disabled={properties.disabled}
                    choices={properties.kinds}
                    value={properties.value}
                    onValueChange={properties.onValueChange}
                />
            }
        >
            <ToggleGroup
                variant="segmented"
                size={useFieldSize()}
                aria-label={label()}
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
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle the object changing. */
    readonly onValueChange: (value: JsonObject) => void;
}): JSX.Element {
    // show the members people set by hand, keeping the hidden ones in the value
    const shown = (): readonly ActionInput[] =>
        properties.members.filter((member) => !member.isHidden);

    // set a member's key, or take it out to give none
    const locale = useLocale();
    const change = (name: string, next: JsonValue | undefined): void => {
        const { [name]: _previous, ...rest } = properties.value;
        properties.onValueChange(next === undefined ? rest : { ...rest, [name]: next });
    };

    // set members two to a row, and one to a row beside a struct or a variant
    const isNested = (): boolean =>
        shown().some((member) => member.type.kind === "struct" || member.type.kind === "variant");

    // lay numbers out in one row, each marked by its name, as an inspector's coordinates
    const numbers = () =>
        shown().flatMap((member) =>
            member.type.kind === "number" || member.type.kind === "duration"
                ? [{ member, type: member.type }]
                : [],
        );
    const row = (): JSX.Element => (
        <FieldGroup columns={2}>
            <For each={numbers()}>
                {({ member, type }) => (
                    <NumberValueInput
                        type={type}
                        aria-label={member.title(locale())}
                        value={properties.value[member.name]}
                        disabled={properties.disabled}
                        onValueChange={(next) => change(member.name, next)}
                    >
                        {member.title(locale())}
                    </NumberValueInput>
                )}
            </For>
        </FieldGroup>
    );

    return (
        <Show when={numbers().length < shown().length} fallback={row()}>
            <FieldGroup columns={isNested() ? 1 : 2}>
                <For each={shown()}>
                    {(member) => (
                        <ValueField<JsonValue | undefined>
                            label={member.title(locale())}
                            icon={member.icon}
                            value={properties.value[member.name] ?? undefined}
                            inherited={member.default}
                            onValueChange={(next) => change(member.name, next)}
                            onReset={
                                member.presence === "required"
                                    ? undefined
                                    : () => change(member.name, undefined)
                            }
                            required={member.presence === "required"}
                            disabled={properties.disabled}
                        >
                            {(field) => <ValueInput {...field} type={member.type} />}
                        </ValueField>
                    )}
                </For>
            </FieldGroup>
        </Show>
    );
}

/** Read a value as an object of members, an empty one while none is given. */
function objectOf(value: JsonValue | undefined): JsonObject {
    return value !== undefined && JsonValue.isObject(value) ? value : {};
}
