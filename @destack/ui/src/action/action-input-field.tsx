import type { ActionInput, Choice } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import { type JSX, useLocale } from "@destack/view";
import type { FieldOrientation } from "../field/index.ts";
import { type MIXED, ValueField, ValueInput } from "../value-field/index.ts";

/** The properties of an input's field. */
export interface ActionInputFieldProperties {
    /** The input, with its name, label, icon, description, value type, presence and default. */
    readonly input: ActionInput;
    /** The choices a person picks it from, none for one they type. */
    readonly choices?: readonly Choice[] | undefined;
    /** Whether the label sits above the field or beside it, above by default. */
    readonly orientation?: FieldOrientation | undefined;
    /** The value given, none to leave the default in force, or mixed across objects. */
    readonly value: JsonValue | undefined | typeof MIXED;
    /** Handle a person giving a value, undefined to give none. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}

/** Render the field of an action's input, by its label, its value's type and its default. */
export function ActionInputField(properties: ActionInputFieldProperties): JSX.Element {
    // label it as people call it
    const locale = useLocale();
    const input = (): ActionInput => properties.input;
    const label = (): string => input().title(locale);
    const description = (): string | undefined => {
        const said = input().description;

        return said === undefined ? undefined : locale.render(said);
    };

    return (
        <ValueField<JsonValue | undefined>
            label={label()}
            icon={input().icon}
            description={description()}
            orientation={input().value.kind === "boolean" ? "horizontal" : properties.orientation}
            value={properties.value}
            inherited={input().default}
            onValueChange={properties.onValueChange}
            onReset={
                input().presence === "required"
                    ? undefined
                    : () => properties.onValueChange(undefined)
            }
            required={input().presence === "required"}
        >
            {(field) => <ValueInput {...field} type={input().value} choices={properties.choices} />}
        </ValueField>
    );
}
