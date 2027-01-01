import { autofocus } from "@destack/view/primitives/focus";
import { createMutationObserver } from "@destack/view/primitives/mutation-observer";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { surface } from "@destack/theme/surface";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    createContext,
    createEffect,
    type JSX,
    merge,
    omit,
    Show,
    useContext,
    untrack,
} from "@destack/view";
import {
    Selection,
    type MultipleSelection,
    type SingleSelection,
    valuesOf,
} from "../selection/index.ts";
import { readChoices, useFieldState, useFieldValue } from "../field/state.ts";
import { inputStyle } from "../input/index.ts";
import { useJoin } from "../join/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
} from "@destack/view/declare";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import { schema } from "@destack/schema";

/** The heights of a select. */
const SELECT_SIZES = {
    sm: { title: t.context("option")`Small` },
    default: { title: t.context("option")`Default` },
};

/** The looks of a select: framed as an input, or quiet as a toolbar's button. */
const SELECT_VARIANTS = {
    outline: {
        title: t.context("option")`Outline`,
        description: t`A framed select, as in a form.`,
    },
    ghost: {
        title: t.context("option")`Ghost`,
        description: t`A select without a frame until pointed at, as in a toolbar.`,
    },
};

/** The styles of a select, its picker and its options. */
const styles = style.create({
    // mute the placeholder option
    select: {
        width: "fit-content",
        height: size[2],
        whiteSpace: "nowrap",
        color: {
            default: null,
            ":has(option[data-slot=select-placeholder]:checked)": color.mutedForeground,
        },
        cursor: { default: null, ":disabled": "not-allowed" },
    },
    sm: {
        height: size[1],
        paddingBlock: 0,
        paddingInline: space.controlSm,
        borderColor: { default: "transparent", ":focus-visible": color.ring },
        boxShadow: "none",
    },
    // drop the frame until a pointer rests on it, as a toolbar's buttons do
    ghost: {
        borderColor: "transparent",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
        boxShadow: "none",
    },
    multiple: {
        appearance: "auto",
        height: "auto",
        paddingBlock: space[1],
        whiteSpace: "normal",
    },
    trigger: {
        display: "contents",
    },
    // end a long option on the line
    value: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    item: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space.rowGap,
        minHeight: size.row,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus": color.selected,
        },
        color: color.foreground,
        outlineStyle: "none",
        cursor: { default: "default", ":disabled": "not-allowed" },
        "::checkmark": {
            order: 1,
        },
    },
    label: {
        display: "flex",
        alignItems: "center",
        minHeight: size.row,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    separator: {
        marginBlock: space[1],
        marginInline: `calc(-1 * ${space.popupInset})`,
        height: 0,
        borderTopWidth: stroke.border,
        borderColor: color.border,
    },
});

/** The height of a select. */
export type SelectSize = keyof typeof SELECT_SIZES;

/** The look of a select. */
export type SelectVariant = keyof typeof SELECT_VARIANTS;

/** The properties of a select, the native select's attributes included. */
export type SelectAttributes = Omit<
    JSX.SelectHTMLAttributes<HTMLSelectElement>,
    "class" | "value" | "multiple" | "onChange" | "size" | "disabled" | "placeholder"
> & {
    /** The StyleX styles applied after the select's styles. */
    readonly xstyle?: style.Styles;
    /** Report the highlighted value, undefined without one. */
    readonly onHighlightChange?: ((value: string | undefined) => void) | undefined;
} & (
        | Omit<MultipleSelection, "disallowEmptySelection">
        | Omit<
              Extract<SingleSelection, { readonly disallowEmptySelection: true }>,
              "disallowEmptySelection"
          >
    );

/** The properties of an element of a select, the native element's attributes included. */
export type SelectElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The state the options of a select share. */
interface SelectState {
    /** The chosen values. */
    readonly selection: Selection;
    /** Report the highlighted value, undefined without one. */
    readonly highlight: (value: string | undefined) => void;
}

/** The state of the nearest select, null outside one. */
const SelectContext = createContext<SelectState | null>(null);

/** The properties people change in a select's controls and inspector. */
const SELECT_PROPERTIES = {
    size: field
        .enum(SELECT_SIZES)
        .labeled(t.context("label")`size`)
        .described(t`How tall the select is.`)
        .default("default"),
    variant: field
        .enum(SELECT_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the select shows its frame at rest.`)
        .default("outline"),
    placeholder: field
        .string(schema.string())
        .labeled(t.context("label")`placeholder`)
        .described(t`The hint the select shows before a choice.`)
        .optional(),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(
            t`Refuses choices where the value cannot change now, as its field does when absent.`,
        )
        .optional(),
};

/** Render a native select whose button and picker take the theme where the browser allows. */
export const Select = defineComponent({
    name: "select",
    properties: SELECT_PROPERTIES,
    render(given: RenderProperties<SelectAttributes, typeof SELECT_PROPERTIES>): JSX.Element {
        // edit the value of the field's form
        const properties = useFieldValue(given, {
            value: "value",
            change: "onValueChange",
            read: readChoices,
            settles: true,
        });

        // take the id and state of the nearest field
        const fieldState = useFieldState();
        const join = useJoin();
        const rest = omit(
            properties,
            "multiple",
            "value",
            "defaultValue",
            "onValueChange",
            "onHighlightChange",
            "behavior",
            "placeholder",
            "size",
            "variant",
            "children",
            "xstyle",
            "style",
        );
        const isInvalid = (): boolean =>
            fieldState?.isInvalid() === true || properties["aria-invalid"] === "true";

        // follow the controlled values or the select's own
        const selection = new Selection(
            merge(properties, { disallowEmptySelection: true as const }),
        );

        // show the chosen options on the element once its options exist
        let element: HTMLSelectElement | undefined;
        const focus = autofocus();
        createEffect(selection.values, (values) => {
            if (element !== undefined) {
                choose(element, values);
            }
        });

        // copy a chosen option into the button again once its content changes
        const [observe] = createMutationObserver(
            () => [],
            { characterData: true, childList: true, subtree: true },
            copyChosen,
        );

        return (
            <SelectContext
                value={{
                    selection,
                    highlight: (value) => properties.onHighlightChange?.(value),
                }}
            >
                <select
                    data-slot="select"
                    multiple={properties.multiple}
                    {...fieldState?.attributes()}
                    {...mergeProperties(
                        {
                            ref: (created: HTMLSelectElement) => {
                                element = created;
                                focus(created);
                                observe(created);
                            },
                        },
                        rest,
                    )}
                    onChange={(event) => {
                        // record the person's choice and show the owner's until the owner takes it
                        const select = event.currentTarget;
                        selection.replace(
                            [...select.options]
                                .filter((option) => option.selected)
                                .map((option) => option.value),
                        );
                        if ("value" in properties) {
                            choose(select, valuesOf(properties.value));
                        }
                    }}
                    {...style.attributes(
                        [
                            inputStyle({ invalid: isInvalid() }),
                            styles.select,
                            properties.size === "sm" && [surface.track, styles.sm],
                            properties.variant === "ghost" && styles.ghost,
                            transition.hover,
                            properties.multiple === true && styles.multiple,
                            join(),
                            properties.xstyle,
                        ],
                        properties.style,
                    )}
                >
                    {properties.children}
                    <Show when={properties.multiple === true ? undefined : properties.placeholder}>
                        {(placeholder) => (
                            <option value="" disabled hidden data-slot="select-placeholder">
                                {placeholder()}
                            </option>
                        )}
                    </Show>
                </select>
            </SelectContext>
        );
    },
});

/** Choose exactly the options of a select whose values are listed, the placeholder when none is. */
function choose(select: HTMLSelectElement, values: readonly string[]): void {
    for (const option of select.options) {
        option.selected =
            values.includes(option.value) ||
            (values.length === 0 && option.value === "" && option.hasAttribute("hidden"));
    }
}

/** Choose each chosen option whose content changed again, as a browser copies it only then. */
function copyChosen(changes: readonly MutationRecord[]): void {
    // find the options whose content changed
    const options = new Set(
        changes.map(({ target }) =>
            (target instanceof Element ? target : target.parentElement)?.closest("option"),
        ),
    );

    // choose the chosen ones again
    for (const option of options) {
        if (option?.selected === true) {
            option.selected = false;
            option.selected = true;
        }
    }
}

/** The properties of a select's button, whose label the select itself takes. */
export type SelectTriggerProperties = Omit<
    SelectElementProperties<JSX.ButtonHTMLAttributes<HTMLButtonElement>>,
    "aria-label" | "aria-labelledby"
>;

/** Render the button a select shows its chosen option in. */
export function SelectTrigger(properties: SelectTriggerProperties): JSX.Element {
    return renderElement("button", "select-trigger", properties, styles.trigger);
}

/** Render a copy of the chosen option inside a select's button. */
export function SelectValue(
    properties: SelectElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    return renderElement("selectedcontent", "select-value", properties, styles.value);
}

/** Group the options a select's picker lists. */
export function SelectContent(properties: { readonly children?: JSX.Element }): JSX.Element {
    return <>{properties.children}</>;
}

/** Render an option of a select, checked when chosen. */
export function SelectItem(
    properties: SelectElementProperties<JSX.OptionHTMLAttributes<HTMLOptionElement>>,
): JSX.Element {
    // follow the select's selection from the moment the option exists, however late it renders
    const select = useContext(SelectContext);
    const selection = select?.selection;
    let option: HTMLOptionElement | undefined;
    createEffect(
        () => selection?.isSelected(String(properties.value ?? "")),
        (isSelected) => {
            if (option !== undefined && isSelected !== undefined) {
                option.selected = isSelected;
            }
        },
    );

    return renderElement(
        "option",
        "select-item",
        properties,
        [text.sm, state.disabled, styles.item, transition.hover],
        {
            ref: (created: HTMLOptionElement) => {
                option = created;
            },
            // report the highlighted option
            onPointerEnter: () => select?.highlight(String(properties.value ?? "")),
            onPointerLeave: () => select?.highlight(undefined),
            onFocus: () => select?.highlight(String(properties.value ?? "")),
            onBlur: () => select?.highlight(undefined),
            // mark the first chosen option in the markup, which the effect follows from then on
            get defaultSelected() {
                return untrack(() => selection?.isSelected(String(properties.value ?? "")));
            },
        },
    );
}

/** Render a group of a select's options under a label. */
export function SelectGroup(
    properties: SelectElementProperties<JSX.OptgroupHTMLAttributes<HTMLOptGroupElement>>,
): JSX.Element {
    return renderElement("optgroup", "select-group", properties, null);
}

/** Render the label of a group of a select's options. */
export function SelectLabel(
    properties: SelectElementProperties<JSX.HTMLAttributes<HTMLLegendElement>>,
): JSX.Element {
    return renderElement("legend", "select-label", properties, [text.xs, styles.label]);
}

/** Render a line between a select's options. */
export function SelectSeparator(
    properties: SelectElementProperties<JSX.HTMLAttributes<HTMLHRElement>>,
): JSX.Element {
    return renderElement("hr", "select-separator", properties, styles.separator);
}

/** The properties of a select, its native attributes included. */
export type SelectProperties = ComponentProperties<typeof Select>;
