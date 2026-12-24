import { autofocus } from "@destack/view/primitives/focus";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import {
    color,
    motion,
    radius,
    size,
    space,
    stroke,
    weight,
    swatch,
} from "@destack/theme/tokens.stylex";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { type JSX, merge, omit, onSettled } from "@destack/view";
import { readText, takeText, useFieldState, useFieldValue } from "../field/state.ts";
import { useFieldSize } from "../field/field.tsx";
import { useJoin } from "../join/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
} from "@destack/view/declare";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import { schema } from "@destack/schema";

/** The looks of an input: framed, or plain as a title is. */
export const INPUT_VARIANTS = {
    outline: { title: t.context("option")`Outline`, description: t`A framed field, as in a form.` },
    plain: {
        title: t.context("option")`Plain`,
        description: t`A field without a frame, as in a toolbar or a search bar.`,
    },
};

/** The styles of an input and of every control that looks like one. */
const styles = style.create({
    box: {
        paddingInline: space.controlBase,
        borderWidth: stroke.border,
        borderColor: { default: color.input, ":focus-visible": color.ring },
        borderRadius: radius[3],
        outlineOffset: `calc(-1 * ${stroke.border})`,
        color: color.foreground,
        transitionProperty: "border-color, outline-color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        "::placeholder": { color: color.mutedForeground },
    },
    // leave the frame to what is around it, or to the caret alone
    plain: {
        paddingInline: 0,
        borderWidth: 0,
        borderRadius: 0,
        outlineStyle: "none",
        backgroundColor: "transparent",
        boxShadow: "none",
    },
    input: {
        width: "100%",
        minWidth: 0,
        height: size[2],
        paddingBlock: space[1],
        cursor: { default: "text", ":disabled": "not-allowed" },
        "::selection": { backgroundColor: swatch.accentSolid, color: swatch.accentLabel },
        "::file-selector-button": {
            height: "100%",
            marginInlineEnd: space[2],
            color: color.foreground,
            fontWeight: weight.medium,
        },
        "::-webkit-search-cancel-button": { display: "none" },
    },
    // set a dense panel's input a small control high, filled instead of framed
    sm: {
        height: size[1],
        borderColor: {
            default: "transparent",
            ":focus-visible": color.ring,
            ":is([aria-invalid=true])": swatch.destructiveMark,
        },
        boxShadow: "none",
    },
});

/** The look of an input: its own frame, or none. */
export type InputVariant = keyof typeof INPUT_VARIANTS;

/** The look and state of an input's styles. */
export interface InputStyleOptions {
    /** The look, outline by default. */
    readonly variant?: InputVariant | undefined;
    /** Whether the value is refused, which marks the box destructive. */
    readonly invalid?: boolean;
}

/** Return the StyleX styles of an input's box. */
export function inputStyle(options: InputStyleOptions = {}): style.Styles {
    return [
        text.sm,
        state.typed,
        state.focus,
        state.disabled,
        styles.box,
        options.variant === "plain" && styles.plain,
        options.invalid === true && state.invalid,
    ];
}

/** The properties of an input, the native input's attributes included. */
export type InputAttributes = Omit<
    JSX.InputHTMLAttributes<HTMLInputElement>,
    "class" | "placeholder" | "disabled" | "readonly" | "required"
> &
    ElementProperties;

/** The properties people change in an input's controls and inspector. */
const INPUT_PROPERTIES = {
    variant: field
        .enum(INPUT_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the field shows its frame.`)
        .default("outline"),
    placeholder: field
        .string(schema.string())
        .labeled(t.context("label")`placeholder`)
        .described(t`The hint the field shows while it is empty.`)
        .optional(),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(
            t`Refuses input where the value cannot change now, as its field does when absent.`,
        )
        .optional(),
    readonly: field
        .boolean()
        .labeled(t.context("label")`read only`)
        .described(t`Shows the value, which a person can select but not change.`)
        .default(false),
    required: field
        .boolean()
        .labeled(t.context("label")`required`)
        .described(t`Asks for a value before its form submits.`)
        .default(false),
};

/** Render a native input, tied to the label, descriptions and state of its field. */
export const Input = defineComponent({
    name: "input",
    properties: INPUT_PROPERTIES,
    render(given: RenderProperties<InputAttributes, typeof INPUT_PROPERTIES>): JSX.Element {
        // edit the value of the field's form
        const properties = useFieldValue(given, {
            value: "value",
            change: "onInput",
            read: readText,
            take: takeText,
        });

        // take the id, descriptions and state of the nearest field
        const fieldState = useFieldState();
        const fieldSize = useFieldSize();
        const join = useJoin();
        const isInvalid = (): boolean =>
            fieldState?.isInvalid() === true || properties["aria-invalid"] === "true";

        // bind autofocus and adopt any pre-hydration value already typed into the input
        const focus = autofocus();
        let target: HTMLInputElement | undefined;
        let typed: string | undefined;
        onSettled(() => {
            if (
                target !== undefined &&
                typed !== undefined &&
                target.value === target.defaultValue
            ) {
                target.value = typed;
                target.dispatchEvent(new InputEvent("input", { bubbles: true }));
            }
        });
        const bind = (element: HTMLInputElement): void => {
            // capture characters typed into an SSR-rendered input before hydration
            target = element;
            if (element.value !== element.defaultValue) {
                typed = element.value;
            }
            focus(element);
        };

        return renderElement(
            "input",
            "input",
            omit(properties, "variant"),
            () => [
                inputStyle({ variant: properties.variant, invalid: isInvalid() }),
                styles.input,
                fieldSize === "sm" && [
                    properties.variant !== "plain" && surface.track,
                    text.chrome,
                    styles.sm,
                ],
                join(),
            ],
            merge(fieldState?.attributes() ?? {}, { ref: bind }),
        );
    },
});

/** The properties of an input, its native attributes included. */
export type InputProperties = ComponentProperties<typeof Input>;
