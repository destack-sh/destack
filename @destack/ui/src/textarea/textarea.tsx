import { autofocus } from "@destack/view/primitives/focus";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { type JSX, merge, omit } from "@destack/view";
import { readText, takeText, useFieldState, useFieldValue } from "../field/state.ts";
import { Input, inputStyle } from "../input/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of a textarea over an input's box. */
const styles = style.create({
    textarea: {
        display: "flex",
        fieldSizing: "content",
        width: "100%",
        minHeight: space[9],
        paddingBlock: space[2],
        cursor: { default: "text", ":disabled": "not-allowed" },
    },
    plain: {
        minHeight: "1lh",
        paddingBlock: 0,
        resize: "none",
    },
});

/** The properties of a textarea besides its declared ones: its native attributes and its part. */
export type TextareaAttributes = Omit<
    JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
    "class" | keyof typeof Input.properties
> &
    ElementProperties;

/** Render a native textarea that grows with its content, tied to its field. */
export const Textarea = defineComponent({
    name: "textarea",
    properties: Input.properties,
    render(given: RenderProperties<TextareaAttributes, typeof Input.properties>): JSX.Element {
        // edit the value of the field's form
        const properties = useFieldValue(given, {
            value: "value",
            change: "onInput",
            read: readText,
            take: takeText,
        });

        // take the id, descriptions and state of the nearest field
        const fieldState = useFieldState();
        const isInvalid = (): boolean =>
            fieldState?.isInvalid() === true || properties["aria-invalid"] === "true";

        return renderElement(
            "textarea",
            "textarea",
            omit(properties, "variant"),
            () => [
                inputStyle({ variant: properties.variant, invalid: isInvalid() }),
                styles.textarea,
                properties.variant === "plain" && styles.plain,
            ],
            merge(fieldState?.attributes() ?? {}, {
                ref: autofocus(),
            }),
        );
    },
});

/** The properties of a textarea, its native attributes included. */
export type TextareaProperties = ComponentProperties<typeof Textarea>;
