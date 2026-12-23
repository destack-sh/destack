import { t } from "@destack/locale";
import * as style from "@destack/style";
import {
    createControllableSignal,
    type JSX,
    omit,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { AutocompleteContext } from "../autocomplete/index.ts";
import { readText, useFieldState, useFieldValue } from "../field/state.ts";
import { handleFormReset } from "../form-input/index.ts";
import { Icon } from "../icon/index.ts";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "../input-group/index.ts";
import { type InputProperties, verbatim } from "../input/index.ts";
import { mergeProperties } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of a search field. */
const styles = style.create({
    input: {
        "::-webkit-search-cancel-button": { display: "none" },
    },
});

/** The properties of a search field besides its declared ones: its input's other attributes. */
export type SearchFieldAttributes = Omit<
    InputProperties,
    "type" | "value" | "onSubmit" | "variant" | keyof typeof InputGroupInput.properties
> & {
    /** The text searched for, which makes the field controlled. */
    readonly value?: string;
    /** The text the field starts from when uncontrolled. */
    readonly defaultValue?: string;
    /** Handle the text changing. */
    readonly onValueChange?: (value: string) => void;
    /** Handle the text a person searches for by Enter. */
    readonly onSubmit?: (value: string) => void;
    /** Handle the text being cleared, by the button or Escape. */
    readonly onClear?: () => void;
};

/** Render a field to search by, cleared by its button or Escape. */
export const SearchField = defineComponent({
    name: "searchField",
    properties: InputGroupInput.properties,
    render(
        given: RenderProperties<SearchFieldAttributes, typeof InputGroupInput.properties>,
    ): JSX.Element {
        // edit the value of the field's form
        const properties = useFieldValue(given, {
            value: "value",
            change: "onValueChange",
            read: readText,
        });

        // follow the controlled text or the field's own
        const locale = useLocale();
        const fieldState = useFieldState();
        const [value, setValue] = createControllableSignal<string>({
            isControlled: () => properties.value !== undefined,
            value: () => properties.value ?? "",
            defaultValue: untrack(() => properties.defaultValue) ?? "",
            onChange: (next) => properties.onValueChange?.(next),
        });
        let input: HTMLInputElement | undefined;

        // drive the autocomplete around
        const autocomplete = useContext(AutocompleteContext);
        autocomplete?.follow({
            get value() {
                return value();
            },
            onValueChange: setValue,
        });
        const driven =
            autocomplete === null
                ? {}
                : omit(
                      autocomplete.input(() => locale().direction),
                      "value",
                      "onInput",
                      "onKeyDown",
                  );
        const form = (): HTMLFormElement | null | undefined => input?.form;
        const rest = omit(
            properties,
            "value",
            "defaultValue",
            "onValueChange",
            "onSubmit",
            "onClear",
            "xstyle",
        );
        handleFormReset(
            () => form(),
            () => setValue(properties.defaultValue ?? ""),
        );
        const clear = (): void => {
            setValue("");
            properties.onClear?.();
            input?.focus();
        };

        // leave a field that takes no input
        const isEditable = (): boolean =>
            properties.disabled !== true &&
            !properties.readonly &&
            fieldState?.isDisabled() !== true;

        // take the keys of a search
        const keys = (event: KeyboardEvent): void => {
            // search, or clear what there is before Escape closes something around
            if (event.isComposing || autocomplete?.steer(event, locale().direction) === true) {
                return;
            } else if (event.key === "Enter") {
                properties.onSubmit?.(value());
            } else if (event.key === "Escape" && value() !== "" && isEditable()) {
                event.preventDefault();
                event.stopPropagation();
                clear();
            }
        };

        return (
            <InputGroup data-slot="search-field" xstyle={properties.xstyle}>
                <InputGroupAddon>
                    <Icon icon="search" />
                </InputGroupAddon>
                <InputGroupInput
                    enterkeyhint="search"
                    placeholder={locale().render(t.context("label")`Search`)}
                    aria-label={
                        fieldState === null
                            ? locale().render(t.context("label")`Search`)
                            : undefined
                    }
                    {...mergeProperties(
                        {
                            ...verbatim,
                            ref: (element: HTMLInputElement) => (input = element),
                            onInput: (
                                event: InputEvent & { readonly currentTarget: HTMLInputElement },
                            ) =>
                                autocomplete === null
                                    ? setValue(event.currentTarget.value)
                                    : autocomplete.type(event.currentTarget.value),
                            onKeyDown: keys,
                        },
                        mergeProperties(driven, rest),
                    )}
                    type="search"
                    value={value()}
                    xstyle={styles.input}
                />
                <Show when={value() !== "" && isEditable()}>
                    <InputGroupAddon align="inline-end">
                        <InputGroupButton
                            isIconOnly
                            size="sm"
                            tabindex={-1}
                            aria-label={locale().render(t.context("action")`Clear`)}
                            onClick={clear}
                        >
                            <Icon icon="x" />
                        </InputGroupButton>
                    </InputGroupAddon>
                </Show>
            </InputGroup>
        );
    },
});

/** The properties of a search field, the native input's attributes included. */
export type SearchFieldProperties = ComponentProperties<typeof SearchField>;
