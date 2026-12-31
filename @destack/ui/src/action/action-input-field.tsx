import type { ActionInput } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import { type FormField, type JSX, useLocale } from "@destack/view";
import type { FieldOrientation } from "../field/index.ts";
import { type InputProperties, ValueField, type ValueLayout } from "../value-field/index.ts";

/** The properties of an input's field. */
export interface ActionInputFieldProperties {
    /** The input, with its name, label, icon, description, value type, presence and default. */
    readonly input: ActionInput;
    /** Whether the label sits above the field or beside it, above by default. */
    readonly orientation?: FieldOrientation | undefined;
    /** How the input lays out, one control by default. */
    readonly layout?: ValueLayout | undefined;
    /** The value given, none to leave the default in force. */
    readonly value: JsonValue | undefined;
    /** Handle a person giving a value, undefined to give none. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
    /** The value of a form it edits, none outside a form. */
    readonly field?: FormField<unknown> | undefined;
    /** Whether a person reads the value and does not change it. */
    readonly readonly?: boolean | undefined;
    /** Render the input of the value, such as a value input of the input's type. */
    readonly children: (input: InputProperties<JsonValue | undefined>) => JSX.Element;
}

/** Render the field of an action's input, by its label, its value's type and its default. */
export function ActionInputField(properties: ActionInputFieldProperties): JSX.Element {
    // label it as people call it
    const locale = useLocale();
    const input = (): ActionInput => properties.input;
    const label = (): string => input().title(locale());
    const description = (): string | undefined => {
        const said = input().description;

        return said === undefined ? undefined : locale().render(said);
    };

    return (
        <ValueField<JsonValue | undefined>
            mixed={false}
            label={label()}
            icon={input().icon}
            description={description()}
            orientation={input().type.kind === "boolean" ? "horizontal" : properties.orientation}
            layout={properties.layout}
            value={properties.value}
            inherited={input().default}
            onValueChange={properties.onValueChange}
            onReset={
                input().presence === "required"
                    ? undefined
                    : () => properties.onValueChange(undefined)
            }
            required={input().presence === "required"}
            readonly={properties.readonly}
            field={properties.field}
        >
            {(field) => properties.children(field)}
        </ValueField>
    );
}
