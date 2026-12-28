import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, size, space } from "@destack/theme/tokens.stylex";
import {
    flush,
    type JSX,
    merge,
    omit,
    onCleanup,
    Show,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { type ButtonProperties } from "../button/index.ts";
import { useFieldState, useFieldValue } from "../field/state.ts";
import { FormInput, isFormControl } from "../form-input/index.ts";
import { Icon } from "../icon/index.ts";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "../input-group/index.ts";
import type { InputProperties } from "../input/index.ts";
import { Move } from "../interaction/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import {
    NumberFieldContext,
    NumberFieldState,
    type NumberFieldOptions,
    type NumberFieldStep,
    useNumberField,
} from "./state.ts";
import { field } from "@destack/object";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** How long a button is pressed before it steps again, in milliseconds, as Base UI's. */
const REPEAT_DELAY = 400;

/** How often a pressed button steps, in milliseconds, as Base UI's. */
const REPEAT_INTERVAL = 60;

/** How far a pointer moves for each step it scrubs, in pixels, as Base UI's. */
const SCRUB_DISTANCE = 2;

/** The properties people change in a number field's controls and inspector. */
const NUMBER_FIELD_PROPERTIES = {
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(
            t`Refuses input where the number cannot change now, as its field does when absent.`,
        )
        .optional(),
    readOnly: field
        .boolean()
        .labeled(t.context("label")`read only`)
        .described(t`Shows the number, which a person cannot change.`)
        .default(false),
};

/** The styles of a number field. */
const styles = style.create({
    field: {
        position: "relative",
        width: "100%",
        minWidth: 0,
    },
    input: {
        fontVariantNumeric: "tabular-nums",
    },
    steps: {
        gap: 0,
        paddingInline: space[1],
    },
    stacked: {
        display: "grid",
        gridAutoFlow: { default: "row", [media.pointerCoarse]: "column" },
    },
    step: {
        width: { default: space[5], [media.pointerCoarse]: size[2] },
        height: { default: space[3], [media.pointerCoarse]: size[1] },
        padding: 0,
        fontSize: { default: `calc(10 / 4 * ${space[1]})`, [media.pointerCoarse]: space[4] },
    },
    decrement: {
        order: { default: null, [media.pointerCoarse]: -1 },
    },
    scrub: {
        width: "fit-content",
        cursor: "ew-resize",
        userSelect: "none",
        touchAction: "none",
    },
    prefix: {
        display: "inline-grid",
        placeItems: "center",
        minWidth: space[4],
        color: color.mutedForeground,
    },
});

/** The names of what only a number field reads. */
const OPTIONS = [
    "value",
    "defaultValue",
    "onValueChange",
    "onValueCommitted",
    "onHighlightChange",
    "min",
    "max",
    "step",
    "smallStep",
    "largeStep",
    "snapOnStep",
    "allowOutOfRange",
    "allowWheelScrub",
    "format",
    "units",
    "unit",
    "onUnitChange",
    "disabled",
    "readOnly",
    "required",
    "name",
    "form",
] as const;

/** The attributes of a number field that are its input's. */
const ATTRIBUTES = [
    "placeholder",
    "id",
    "aria-label",
    "aria-labelledby",
    "aria-describedby",
    "aria-invalid",
] as const;

/** The properties of a number field besides its declared ones: its options and attributes. */
export type NumberFieldAttributes = NumberFieldOptions &
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | keyof NumberFieldOptions> &
    ElementProperties;

/** Render a field of a number, written and read as people of the language write it. */
export const NumberField = defineComponent({
    name: "numberField",
    properties: NUMBER_FIELD_PROPERTIES,
    render(
        given: RenderProperties<NumberFieldAttributes, typeof NUMBER_FIELD_PROPERTIES>,
    ): JSX.Element {
        // edit the value of the field's form
        const properties = useFieldValue(given, {
            value: "value",
            change: "onValueChange",
            read: (value) => (typeof value === "number" ? value : undefined),
        });

        // share the number with the parts
        const state = new NumberFieldState(properties, useFieldState(), useLocale());
        let element: HTMLElement | undefined;
        const rest = omit(properties, ...OPTIONS, ...ATTRIBUTES, "children");

        return (
            <NumberFieldContext value={state}>
                {renderElement("div", "number-field", rest, styles.field, {
                    ref: (created: HTMLElement) => (element = created),
                    get "data-disabled"() {
                        return state.isDisabled() ? "" : undefined;
                    },
                    get children() {
                        return (
                            <>
                                {contentOr(properties, () => (
                                    <NumberFieldParts />
                                ))}
                                <Show when={isFormControl(properties) || state.refusal() !== ""}>
                                    <FormInput
                                        name={properties.name}
                                        form={properties.form}
                                        disabled={state.isDisabled()}
                                        value={String(state.value() ?? "")}
                                        error={state.refusal()}
                                        onReset={() => state.reset()}
                                        onFocus={() => element?.querySelector("input")?.focus()}
                                    />
                                </Show>
                            </>
                        );
                    },
                })}
            </NumberFieldContext>
        );
    },
});

/** The properties of a number field, with its element's attributes. */
export type NumberFieldProperties = ComponentProperties<typeof NumberField>;

/** Render the usual parts of a number field. */
function NumberFieldParts(): JSX.Element {
    return (
        <InputGroup>
            <NumberFieldInput />
            <InputGroupAddon align="inline-end" xstyle={styles.steps}>
                <span {...style.attrs(styles.stacked)}>
                    <NumberFieldIncrement xstyle={styles.step}>
                        <Icon icon="chevron-up" />
                    </NumberFieldIncrement>
                    <NumberFieldDecrement xstyle={[styles.step, styles.decrement]}>
                        <Icon icon="chevron-down" />
                    </NumberFieldDecrement>
                </span>
            </InputGroupAddon>
        </InputGroup>
    );
}

/** Render the input of a number field, which the arrow keys step. */
export function NumberFieldInput(
    properties: Omit<InputProperties, "value" | "type" | "name" | "form">,
): JSX.Element {
    // step by keys, and by the wheel where it may
    const state = useNumberField();
    const options = state.options;
    const attributes = merge(() => attributesOf(options));
    const keys = (event: KeyboardEvent): void => {
        // step, or settle by Enter and leave the form its submit
        const direction = directionOf(event);
        if (event.isComposing) {
            return;
        } else if (event.key === "Enter") {
            state.commit();
        } else if (direction !== undefined && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            state.step(direction, sizeOf(event));
            flush();
            state.finish();
        }
        // move to a limit, which leaves the caret where the field has none
        else if (event.key === "Home" && options.min !== undefined) {
            event.preventDefault();
            state.toLimit("min");
        } else if (event.key === "End" && options.max !== undefined) {
            event.preventDefault();
            state.toLimit("max");
        }
    };
    const wheel = (event: WheelEvent): void => {
        // leave the wheel to the page unless the field takes it
        const isFocused = event.currentTarget === document.activeElement;
        if (options.allowWheelScrub === true && isFocused && event.deltaY !== 0) {
            event.preventDefault();
            state.step(event.deltaY < 0 ? 1 : -1, sizeOf(event));
            flush();
            state.finish();
        }
    };

    return (
        <InputGroupInput
            {...mergeProperties(
                {
                    type: "text",
                    get inputmode() {
                        return state.keyboard();
                    },
                    autocomplete: "off",
                    spellcheck: "false" as const,
                    role: "spinbutton" as const,
                    get "aria-valuenow"() {
                        return state.value();
                    },
                    get "aria-valuetext"() {
                        return state.written() || undefined;
                    },
                    get "aria-valuemin"() {
                        return state.options.min;
                    },
                    get "aria-valuemax"() {
                        return state.options.max;
                    },
                    onKeyDown: keys,
                    onWheel: wheel,
                    onInput: (event: InputEvent & { readonly currentTarget: HTMLInputElement }) =>
                        state.type(event.currentTarget.value),
                    onBlur: () => state.commit(),
                },
                merge(
                    () => (state.refusal() === "" ? {} : { "aria-invalid": "true" as const }),
                    attributes,
                    omit(properties, "xstyle"),
                ),
            )}
            value={state.shown()}
            disabled={state.isDisabled()}
            readonly={options.readOnly}
            required={options.required}
            {...(options.form === undefined ? {} : { form: options.form })}
            xstyle={[styles.input, properties.xstyle]}
        />
    );
}

/** Render the button that steps a number up. */
export function NumberFieldIncrement(properties: ButtonProperties): JSX.Element {
    const locale = useLocale();

    return (
        <NumberFieldStepButton
            {...properties}
            direction={1}
            label={locale().render(t.context("action")`Increase`)}
        />
    );
}

/** Render the button that steps a number down. */
export function NumberFieldDecrement(properties: ButtonProperties): JSX.Element {
    const locale = useLocale();

    return (
        <NumberFieldStepButton
            {...properties}
            direction={-1}
            label={locale().render(t.context("action")`Decrease`)}
        />
    );
}

/** Render a button that steps a number, again and again while it is pressed. */
function NumberFieldStepButton(
    properties: ButtonProperties & {
        /** The way it steps. */
        readonly direction: 1 | -1;
        /** What it does. */
        readonly label: string;
    },
): JSX.Element {
    // step as it is pressed, then again after a while
    const state = useNumberField();
    const { clock } = useEnvironment();
    let timer: number | undefined;
    let isPressed = false;
    const stop = (): void => {
        // settle once, as the button is let go
        clock.clearTimeout(timer);
        if (isPressed) {
            isPressed = false;
            state.finish();
        }
    };
    const repeat = (amount: NumberFieldStep, delay: number): void => {
        timer = clock.setTimeout(() => {
            // stop at the limit, where the button takes no more events
            state.step(properties.direction, amount);
            flush();
            if (state.canStep(properties.direction)) {
                repeat(amount, REPEAT_INTERVAL);
            } else {
                stop();
            }
        }, delay);
    };
    onCleanup(stop);
    const start = (event: PointerEvent): void => {
        // leave the focus where it is, and other buttons of the pointer alone
        if (event.button === 0) {
            event.preventDefault();
            stop();
            isPressed = true;
            state.step(properties.direction, sizeOf(event));
            flush();
            repeat(sizeOf(event), REPEAT_DELAY);
        }
    };

    return (
        <InputGroupButton
            data-slot={
                properties.direction === 1 ? "number-field-increment" : "number-field-decrement"
            }
            tabindex={-1}
            aria-label={properties.label}
            disabled={!state.canStep(properties.direction)}
            onPointerDown={start}
            onPointerUp={stop}
            onPointerLeave={stop}
            onPointerCancel={stop}
            onClick={(event) => {
                // step by what presses without a pointer, such as a screen reader
                if (event.detail === 0) {
                    state.step(properties.direction);
                    flush();
                    state.finish();
                }
            }}
            {...omit(properties, "direction", "label")}
        />
    );
}

/** Render what a pointer drags sideways to step a number, such as its label. */
export function NumberFieldScrubArea(
    properties: Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class"> & ElementProperties,
): JSX.Element {
    // step for each few pixels
    const state = useNumberField();
    const { clock } = useEnvironment();
    let left = 0;
    const move = new Move(
        {
            orientation: "horizontal",
            keys: [],
            distance: SCRUB_DISTANCE,
            onMoveStart: () => (left = 0),
            onMoveEnd: () => state.drop(),
            onMove: (event) => {
                left += event.deltaX;
                const steps = Math.trunc(left / SCRUB_DISTANCE);
                if (steps !== 0) {
                    left -= steps * SCRUB_DISTANCE;
                    const amount = event.shiftKey ? "large" : event.altKey ? "small" : "step";
                    state.drag(steps > 0 ? 1 : -1, amount, Math.abs(steps));
                    flush();
                }
            },
        },
        clock,
    );

    return renderElement(
        "span",
        "number-field-scrub-area",
        properties,
        styles.scrub,
        mergeProperties({ role: "presentation" as const }, move.attributes()),
    );
}

/** Read the attributes of a number field that are its input's. */
function attributesOf(
    options: NumberFieldOptions,
): Pick<InputProperties, (typeof ATTRIBUTES)[number]> {
    // leave out those not set, which the field around it sets
    const label = options["aria-label"];
    const labels = options["aria-labelledby"];
    const descriptions = options["aria-describedby"];
    const isInvalid = options["aria-invalid"];

    return {
        ...(options.id === undefined ? {} : { id: options.id }),
        ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
        ...(label === undefined ? {} : { "aria-label": label }),
        ...(labels === undefined ? {} : { "aria-labelledby": labels }),
        ...(descriptions === undefined ? {} : { "aria-describedby": descriptions }),
        ...(isInvalid === undefined ? {} : { "aria-invalid": isInvalid }),
    };
}

/** Read the way a key steps, undefined for another key. */
function directionOf(event: KeyboardEvent): 1 | -1 | undefined {
    return event.key === "ArrowUp" || event.key === "PageUp"
        ? 1
        : event.key === "ArrowDown" || event.key === "PageDown"
          ? -1
          : undefined;
}

/** Read how far an event steps: finer with Alt, coarser with Shift and by pages. */
function sizeOf(event: KeyboardEvent | WheelEvent | PointerEvent): NumberFieldStep {
    const isPage = event instanceof KeyboardEvent && event.key.startsWith("Page");

    return event.shiftKey || isPage ? "large" : event.altKey ? "small" : "step";
}

/** Render a short mark before a number, a letter or an icon, which a pointer drags to scrub it. */
export function NumberFieldPrefix(properties: {
    /** What the number is called, shown on the mark's tooltip, the field's label by default. */
    readonly label?: string;
    /** The mark, such as `W` or an icon. */
    readonly children: JSX.Element;
}): JSX.Element {
    const state = useNumberField();

    return (
        <InputGroupAddon align="inline-start">
            <Tooltip>
                <TooltipTrigger
                    render={(attributes) => (
                        <NumberFieldScrubArea {...attributes} xstyle={styles.prefix}>
                            {properties.children}
                        </NumberFieldScrubArea>
                    )}
                />
                <TooltipContent>{properties.label ?? state.options["aria-label"]}</TooltipContent>
            </Tooltip>
        </InputGroupAddon>
    );
}
