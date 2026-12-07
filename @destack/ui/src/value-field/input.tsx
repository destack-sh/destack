import type { Choice } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { t } from "@destack/locale";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The most choices with icons laid out side by side as segments, past which they go in a menu. */
const SEGMENTS = 4;

/** The most choices with words alone laid out side by side, as more do not fit a field's width. */
const WORD_SEGMENTS = 3;

/** The styles of a choice's input. */
const styles = style.create({
    control: {
        width: "100%",
    },
});

/** The properties of a value's input: its value, its name, and where changes go. */
export interface InputProperties<Value> {
    /** The value, none while none is given. */
    readonly value: Value | undefined;
    /** Handle the value changing. */
    readonly onValueChange: (value: Value) => void;
    /** What a set of parts is called, shown as its legend, none for one control. */
    readonly label?: string | undefined;
    /** What the input is called where no label shows. */
    readonly "aria-label": string | undefined;
    /** The id of the element describing the value, none without one. */
    readonly "aria-describedby"?: string | undefined;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Whether a form needs a value. */
    readonly required?: boolean | undefined;
}

/** Render the input of a choice: segments side by side for a few, else a list. */
export function ChoiceInput(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices a person picks from. */
        readonly choices: readonly Choice[];
    },
): JSX.Element {
    // write each choice by its value, none for the empty key
    const locale = useLocale();
    const choose = (key: string | undefined): void =>
        properties.onValueChange(
            properties.choices.find((choice) => keyOf(choice.value) === key)?.value,
        );
    const isIconic = (): boolean => properties.choices.every((choice) => choice.icon !== undefined);

    // show segments for few choices, else a select with a placeholder until a required choice is set
    return (
        <Show
            when={properties.choices.length <= (isIconic() ? SEGMENTS : WORD_SEGMENTS)}
            fallback={
                <Select
                    xstyle={styles.control}
                    aria-label={properties["aria-label"]}
                    aria-describedby={properties["aria-describedby"]}
                    required={properties.required}
                    disabled={properties.disabled}
                    value={keyOf(properties.value)}
                    placeholder={
                        properties.required === true
                            ? locale.render(t.context("option")`Choose…`)
                            : undefined
                    }
                    onValueChange={choose}
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {/* None, where a form takes an empty value */}
                        <Show when={properties.required !== true}>
                            <SelectItem value="">
                                {locale.render(t.context("option")`Choose…`)}
                            </SelectItem>
                        </Show>
                        <For each={properties.choices}>
                            {(choice) => (
                                <SelectItem value={keyOf(choice.value)}>{choice.title}</SelectItem>
                            )}
                        </For>
                    </SelectContent>
                </Select>
            }
        >
            {/* Segments, for a few choices side by side */}
            <ToggleGroup
                variant="segmented"
                size="sm"
                xstyle={styles.control}
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                disabled={properties.disabled === true}
                value={keyOf(properties.value)}
                {...(properties.required === true
                    ? { disallowEmptySelection: true as const, onValueChange: choose }
                    : { onValueChange: choose })}
            >
                <For each={properties.choices}>
                    {(choice) => {
                        // show the choice's icon alone where every choice has one, its title when pointed at
                        const segment = (
                            attributes: JSX.HTMLAttributes<HTMLButtonElement> = {},
                        ) => (
                            <ToggleGroupItem
                                {...attributes}
                                value={keyOf(choice.value)}
                                aria-label={isIconic() ? choice.title : undefined}
                            >
                                <Show when={choice.icon}>
                                    <ChoiceIcon choice={choice} />
                                </Show>
                                <Show when={!isIconic()}>{choice.title}</Show>
                            </ToggleGroupItem>
                        );
                        const tip = (): string | undefined =>
                            isIconic() ? choice.title : choice.description;

                        return (
                            <Show when={tip()} fallback={segment()}>
                                {(said) => (
                                    <Tooltip>
                                        <TooltipTrigger render={segment} />
                                        <TooltipContent>{said()}</TooltipContent>
                                    </Tooltip>
                                )}
                            </Show>
                        );
                    }}
                </For>
            </ToggleGroup>
        </Show>
    );
}

/** Write a value as the key of its option, empty for none. */
export function keyOf(value: JsonValue | undefined): string {
    return value === undefined ? "" : JSON.stringify(value);
}
