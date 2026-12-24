import { t } from "@destack/locale";
import type { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxTrigger,
    ComboboxItem,
} from "../combobox/index.ts";
import { ListBoxItemDescription } from "../list-box/index.ts";
import { keyOf } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of the choices found. */
const styles = style.create({
    // describe a choice at its end, quietly
    description: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
});

/** Render the input of a person or an object, found by typing. */
export function FoundInput(properties: ValueInputProperties): JSX.Element {
    // show the value by its choice's title, never by its key before a choice has it
    const locale = useLocale();
    const value = (): string | undefined => {
        const key = keyOf(properties.value);
        const isListed = (properties.choices ?? []).some((each) => keyOf(each.value) === key);

        return isListed ? key : undefined;
    };

    return (
        <Combobox
            value={value()}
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
                placeholder={locale().render(t.context("label")`Choose`)}
            >
                <ComboboxTrigger disabled={properties.disabled === true} />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxEmpty status="complete">
                    {locale().render(t.context("title")`No results`)}
                </ComboboxEmpty>
                <For each={properties.choices ?? []}>
                    {(choice) => (
                        <ComboboxItem value={keyOf(choice.value)} textValue={choice.title}>
                            <ChoiceIcon choice={choice} />
                            {choice.title}
                            <Show when={choice.description}>
                                {(description) => (
                                    <ListBoxItemDescription xstyle={styles.description}>
                                        {description()}
                                    </ListBoxItemDescription>
                                )}
                            </Show>
                        </ComboboxItem>
                    )}
                </For>
            </ComboboxContent>
        </Combobox>
    );
}

/** Read the value of the choice a key is of, undefined for none. */
function valueOf(properties: ValueInputProperties, key: string | undefined): JsonValue | undefined {
    return properties.choices?.find((choice) => keyOf(choice.value) === key)?.value;
}
