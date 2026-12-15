import { t } from "@destack/locale";
import { type ActionInput, type ActionType, Choice } from "@destack/object";
import { type JsonObject, JsonValue, present } from "@destack/schema";
import { For, type JSX, Show, untrack, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { ValueSet } from "./group.tsx";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { ValueLine } from "./line.tsx";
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
    const change = (name: string, next: JsonValue | undefined): void => {
        const { [name]: _previous, ...rest } = properties.value;
        properties.onValueChange(next === undefined ? rest : { ...rest, [name]: next });
    };

    // pair neighbouring numbers in a line, each marked by its icon, else its name
    const lines = () => ValueLine.split(shown(), (member) => member.type.kind);

    return (
        <FieldGroup>
            <For each={lines()}>
                {(line) => (
                    <Show
                        when={line.length > 1}
                        fallback={
                            <MemberInput
                                member={present(line[0], "a line's member")}
                                value={properties.value}
                                disabled={properties.disabled}
                                change={change}
                            />
                        }
                    >
                        <ValueLine>
                            <For each={line}>
                                {(member) => (
                                    <MemberNumber
                                        member={member}
                                        value={properties.value}
                                        disabled={properties.disabled}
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
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Set the member's key, or take it out to give none. */
    readonly change: (name: string, next: JsonValue | undefined) => void;
}

/** Render a member's input under its label. */
function MemberInput(properties: MemberProperties): JSX.Element {
    const locale = useLocale();

    return (
        <ValueField<JsonValue | undefined>
            label={properties.member.title(locale())}
            icon={properties.member.icon}
            value={properties.value[properties.member.name] ?? undefined}
            inherited={properties.member.default}
            onValueChange={(next) => properties.change(properties.member.name, next)}
            onReset={
                properties.member.presence === "required"
                    ? undefined
                    : () => properties.change(properties.member.name, undefined)
            }
            required={properties.member.presence === "required"}
            disabled={properties.disabled}
        >
            {(field) => <ValueInput {...field} type={properties.member.type} />}
        </ValueField>
    );
}

/** Render a number member marked by its icon, else its name, as a line's half. */
function MemberNumber(properties: MemberProperties): JSX.Element {
    // read the member's number type once
    const locale = useLocale();
    const type = untrack(() => {
        const taken = properties.member.type;
        if (taken.kind !== "number" && taken.kind !== "duration") {
            throw new TypeError(`member '${properties.member.name}' takes no number`);
        }

        return taken;
    });

    return (
        <NumberValueInput
            type={type}
            aria-label={properties.member.title(locale())}
            value={properties.value[properties.member.name]}
            disabled={properties.disabled}
            onValueChange={(next) => properties.change(properties.member.name, next)}
        >
            {properties.member.icon === undefined ? (
                properties.member.title(locale())
            ) : (
                <Icon icon={properties.member.icon} />
            )}
        </NumberValueInput>
    );
}

/** Read a value as an object of members, an empty one while none is given. */
function objectOf(value: JsonValue | undefined): JsonObject {
    return value !== undefined && JsonValue.isObject(value) ? value : {};
}
