import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { color, motion, size, space, weight, swatch } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    children,
    createContext,
    createUniqueId,
    For,
    type FormField,
    type JSX,
    omit,
    onCleanup,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import { Button } from "../button/index.ts";
import { Label, type LabelProperties } from "../label/index.ts";
import { FieldContext, FieldState, useFieldState } from "./state.ts";
import { sheet } from "./sheet.stylex.ts";
import { Separator } from "../separator/index.ts";
import { mergeProperties, renderElement, type Render } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surfaces } from "@destack/theme/surface.stylex";

/** The least width of a column of fields, 128 pixels: a select with a two-word value. */
const COLUMN_WIDTH = "8rem";

/** The width of a field group above which responsive fields lay out in a row. */
const RESPONSIVE_QUERY = "@container field-group (min-width: 28rem)";

/** The directions a field lays out its label and control in. */
const ORIENTATIONS = {
    vertical: { title: t.context("option")`Vertical` },
    horizontal: { title: t.context("option")`Horizontal` },
    responsive: {
        title: t.context("option")`Responsive`,
        description: t`In a row where its field group is wide enough, else in a column.`,
    },
};

/** The looks of a legend: a section heading or a label. */
const LEGEND_VARIANTS = {
    legend: { title: t.context("option")`Legend` },
    label: { title: t.context("option")`Label` },
};

/** The properties people change in a field's controls and inspector. */
const FIELD_PROPERTIES = {
    orientation: field
        .enum(ORIENTATIONS)
        .labeled(t.context("label")`orientation`)
        .described(t`Whether the label sits above its control or beside it.`)
        .default("vertical"),
    invalid: field
        .boolean()
        .labeled(t.context("label")`invalid`)
        .described(t`Marks the control and colors the field, as for a refused value.`)
        .default(false),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Refuses input in the field's control.`)
        .default(false),
};

/** The properties people change in a legend's controls and inspector. */
const FIELD_LEGEND_PROPERTIES = {
    variant: field
        .enum(LEGEND_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the legend heads a section or reads as a label.`)
        .default("legend"),
};

/** An error as it appears. */
const appear = style.keyframes({
    from: { opacity: 0, transform: `translateY(calc(-1 * ${space[1]}))` },
});

/** The styles of a field and its elements. */
const styles = style.create({
    field: {
        display: "flex",
        width: "100%",
        gap: space[3],
    },
    set: {
        display: "flex",
        flexDirection: "column",
        gap: space[5],
        minWidth: 0,
        margin: 0,
        padding: 0,
        borderWidth: 0,
    },
    legend: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        width: "100%",
        marginBottom: space[3],
        padding: 0,
        fontWeight: weight.medium,
    },
    action: {
        display: "flex",
        alignItems: "center",
        marginInlineStart: "auto",
        fontWeight: weight.regular,
    },
    columns: {
        display: "grid",
        alignItems: "center",
        // measure no width, as columns hold no responsive fields
        containerType: "normal",
    },
    group: {
        containerName: "field-group",
        containerType: "inline-size",
        display: "flex",
        flexDirection: "column",
        width: "100%",
    },
    content: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        gap: space[2],
    },
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        width: "fit-content",
        fontWeight: weight.medium,
    },
    description: {
        color: color.mutedForeground,
    },
    error: {
        color: swatch.destructiveText,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
    },
    below: {
        flexBasis: "100%",
    },
    across: {
        // push a control after the label to the end, leaving it room
        flexGrow: { default: null, ":first-child": 1 },
        flexShrink: 0,
        maxWidth: `calc(100% - ${size[3]})`,
    },
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[1],
        minWidth: 0,
    },
    label: {
        position: "relative",
        "::after": {
            content: "''",
            position: "absolute",
            insetBlock: `calc(-1 * ${space[1]})`,
            insetInline: `calc(-1 * ${space[3]})`,
        },
    },
    conflict: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
    },
    errors: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        paddingInlineStart: space[4],
    },
    separator: {
        position: "relative",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: color.mutedForeground,
    },
    line: {
        position: "absolute",
        insetInline: 0,
        top: "50%",
    },
    separatorContent: {
        position: "relative",
        paddingInline: space[2],
        backgroundColor: surfaces.ground,
    },
});

/** The layout of a field's label and control in each orientation. */
const orientations = style.create({
    vertical: {
        flexDirection: "column",
    },
    horizontal: {
        flexDirection: "row",
        flexWrap: { default: "nowrap", ":has(> [data-slot=field-error])": "wrap" },
        alignItems: {
            default: "center",
            ":has(> [data-slot=field-content])": "flex-start",
        },
    },
    responsive: {
        flexDirection: { default: "column", [RESPONSIVE_QUERY]: "row" },
        alignItems: { default: "stretch", [RESPONSIVE_QUERY]: "center" },
    },
});

/** The text style of a legend in each variant, at each size. */
const legends = {
    default: { legend: text.base, label: text.xs },
    sm: { legend: text.sm, label: text.xs },
} as const;

/** The room between and around fields at each size, a dense label as tall as a control. */
const sizes = {
    default: style.create({
        field: { gap: space[3] },
        set: { gap: space[5] },
        legend: { marginBottom: space[3] },
        label: {},
        across: {},
        group: { rowGap: space[6], columnGap: space[3] },
        columns: { gap: space[3] },
    }),
    sm: style.create({
        field: { gap: space[1] },
        set: { gap: space[1] },
        legend: { marginBottom: space[1], minHeight: size[2] },
        // give a label beside its control the control's height, so their text lines up
        label: { display: "flex", alignItems: "center", minHeight: size[1] },
        // line labels and controls up in two columns, as a property sheet
        across: {
            display: "grid",
            gridTemplateColumns: sheet.columns,
            columnGap: space[4],
        },
        // set the rows as close as a property sheet's
        group: { rowGap: space[1], columnGap: space[1] },
        columns: { gap: space[1] },
    }),
} as const;

/** The look of a label beside its value in a dense panel, quieter than the value. */
const denseLabel = style.create({ quiet: { color: color.mutedForeground } });

/** The look of a label above its control at each size, the label's own where none is given. */
const labels = { default: null, sm: [text.xs, denseLabel.quiet] } as const;

/** The look of a label beside its control at each size, as large as the value. */
const besides = { default: null, sm: [text.sm, denseLabel.quiet] } as const;

/** The grid of a group of fields by its most equal columns, fewer where a column is too narrow. */
const grids = style.create({
    one: { gridTemplateColumns: "minmax(0, 1fr)" },
    two: {
        gridTemplateColumns: `repeat(auto-fill, minmax(max(${COLUMN_WIDTH}, calc(50% - ${space[3]})), 1fr))`,
    },
    three: {
        gridTemplateColumns: `repeat(auto-fill, minmax(max(${COLUMN_WIDTH}, calc(100% / 3 - ${space[3]})), 1fr))`,
    },
});

/** The grid of a group of fields by its count of columns. */
const columns = { 1: grids.one, 2: grids.two, 3: grids.three } as const;

/** The size of the fields inside, from the nearest fieldset or panel that sets one. */
export const FieldSizeContext = createContext<FieldSize>("default");

/** Whether a label sits in a field's header, which lays it out across from the control. */
const FieldHeaderContext = createContext(false);

/** Whether the fields inside sit in a fieldset, false outside any. */
export const FieldSetContext = createContext(false);

/** Read the size of the fields around, the default outside any that sets one. */
export function useFieldSize(): FieldSize {
    return useContext(FieldSizeContext);
}

/** The direction a field lays out its label and control in. */
export type FieldOrientation = keyof typeof ORIENTATIONS;

/** The size of fields: roomy for forms, or small for dense panels such as an inspector. */
export type FieldSize = "default" | "sm";

/** The look of a legend: a section heading or a label. */
export type FieldLegendVariant = keyof typeof LEGEND_VARIANTS;

/** The properties of an element of a field, the native element's attributes included. */
export type FieldElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** The properties of a field besides its declared ones: its native attributes and form value. */
export interface FieldAttributes extends FieldElementProperties<HTMLDivElement> {
    /** The value of a form its control edits, which tells what is wrong with it. */
    readonly field?: FormField<unknown> | undefined;
}

/** The properties of a legend besides its declared ones: its native attributes. */
export type FieldLegendAttributes = FieldElementProperties<HTMLLegendElement>;

/** The properties of a field's error message. */
export interface FieldErrorProperties extends FieldElementProperties<HTMLDivElement> {
    /** The errors to list without children, each shown once, the field's own by default. */
    readonly errors?: readonly ({ readonly message?: string | undefined } | undefined)[];
}

/** Render a field that connects its label, control, descriptions and errors. */
export const Field = defineComponent({
    name: "field",
    properties: FIELD_PROPERTIES,
    render(properties: RenderProperties<FieldAttributes, typeof FIELD_PROPERTIES>): JSX.Element {
        // share one state with the field's elements
        const rest = omit(properties, "orientation", "invalid", "disabled", "field");
        const fieldSize = useFieldSize();
        const fieldState = new FieldState(
            () => properties.invalid,
            () => properties.disabled,
            useLocale(),
            untrack(() => properties.field),
            untrack(() => properties.orientation) === "horizontal",
        );

        // show what the browser says is wrong, and settle on the value as the focus leaves
        const recheck = (event: Event): void => {
            if (isCheckable(event.target)) {
                fieldState.recheck(event.target);
            }
        };
        const refuse = (event: Event): void => {
            // take the browser's place, and its focus on the form's first refused control
            const { target } = event;
            if (isCheckable(target) && fieldState.refuse(target)) {
                event.preventDefault();
                const first = [...(target.form?.elements ?? [])].find(
                    (each) => isCheckable(each) && !each.validity.valid,
                );
                if (first === target) {
                    target.focus();
                }
            }
        };

        // settle on the value as the focus leaves
        const { clock } = useEnvironment();
        let press: AbortController | undefined;
        let isPressed = false;
        onCleanup(() => press?.abort());
        const enter = (event: FocusEvent & { readonly currentTarget: HTMLElement }): void => {
            // tell whether a press outside takes the focus
            if (press === undefined) {
                // follow presses until the value is settled on
                press = new AbortController();
                const { signal } = press;
                const { ownerDocument } = event.currentTarget;
                const options = { signal, capture: true };
                ownerDocument.addEventListener("pointerdown", () => (isPressed = true), options);
                ownerDocument.addEventListener("pointerup", () => (isPressed = false), options);
                ownerDocument.addEventListener("pointercancel", () => (isPressed = false), options);
            }
        };
        const leave = (event: FocusEvent & { readonly currentTarget: HTMLElement }): void => {
            // stay while the focus does or leaves with the window, and skip a field that unmounts
            const { currentTarget, relatedTarget } = event;
            const { ownerDocument } = currentTarget;
            const isInside = relatedTarget instanceof Node && currentTarget.contains(relatedTarget);
            const isUnmounted = press?.signal.aborted === true;
            if (isInside || isUnmounted || !ownerDocument.hasFocus()) {
                return;
            }
            const settle = (): void => {
                // stop following presses
                press?.abort();
                press = undefined;
                isPressed = false;
                fieldState.value?.settle();
            };

            // settle once a press is over, so an error never moves what is pressed
            if (isPressed && press !== undefined) {
                const options = { signal: press.signal, capture: true, once: true };
                const wait = (): void => void clock.setTimeout(settle, 0);
                ownerDocument.addEventListener("pointerup", wait, options);
                ownerDocument.addEventListener("pointercancel", wait, options);
            } else {
                settle();
            }
        };

        return (
            <FieldContext value={fieldState}>
                {renderElement(
                    "div",
                    "field",
                    rest,
                    () => [
                        styles.field,
                        sizes[fieldSize].field,
                        orientations[properties.orientation],
                        properties.orientation === "horizontal" && sizes[fieldSize].across,
                    ],
                    mergeProperties(
                        {
                            role: "group" as const,
                            get "data-orientation"() {
                                return properties.orientation;
                            },
                            get "data-invalid"() {
                                return fieldState.isInvalid() ? "" : undefined;
                            },
                            get "data-disabled"() {
                                return fieldState.isDisabled() ? "" : undefined;
                            },
                        },
                        {
                            onFocusIn: enter,
                            onFocusOut: leave,
                            onInput: recheck,
                            onChange: recheck,
                            ref: (element: HTMLElement) =>
                                element.addEventListener("invalid", refuse, { capture: true }),
                        },
                    ),
                )}
            </FieldContext>
        );
    },
});

/** The properties of a field, its native attributes included. */
export type FieldProperties = ComponentProperties<typeof Field>;

/** Render the label of the nearest field's control. */
export function FieldLabel(properties: LabelProperties): JSX.Element {
    // read the field, and label it as a legend of the same size reads
    const fieldState = useFieldState();
    const fieldSize = useFieldSize();
    const isInHeader = useContext(FieldHeaderContext);
    const rest = omit(properties, "xstyle", "style");

    return (
        <Label
            id={fieldState?.labelId}
            data-slot="field-label"
            for={fieldState?.isGrouped() === true ? undefined : fieldState?.id}
            {...rest}
            xstyle={[
                (fieldState?.isAcross === true ? besides : labels)[fieldSize],
                fieldState?.isAcross === true && [sizes[fieldSize].label, styles.label],
                fieldState?.isAcross === true &&
                    !isInHeader &&
                    fieldSize === "default" &&
                    styles.across,
                fieldState?.isDisabled() === true && state.inert,
                properties.xstyle,
            ]}
        />
    );
}

/** Render a description of the nearest field's control. */
export function FieldDescription(
    properties: FieldElementProperties<HTMLParagraphElement>,
): JSX.Element {
    // describe the field's control for as long as the description renders
    const id = createUniqueId();
    useFieldState()?.describe(id, () => true);

    return renderElement("p", "field-description", properties, [text.sm, styles.description], {
        id,
    });
}

/** Render the nearest field's errors as an alert, or nothing when there are none. */
export function FieldError(properties: FieldErrorProperties): JSX.Element {
    // list the children, else each distinct error message
    const rest = omit(properties, "errors", "children");
    const content = children(() => properties.children);
    const fieldState = useFieldState();
    const given = (): readonly ({ readonly message?: string | undefined } | undefined)[] =>
        properties.errors ?? [{ message: fieldState?.problem() }];
    const messages = (): string[] => [...new Set(given().flatMap((error) => error?.message ?? []))];

    // describe the field's control while there is something to show
    const id = createUniqueId();
    const isShown = (): boolean => content.toArray().length > 0 || messages().length > 0;
    fieldState?.describe(id, isShown);
    fieldState?.showError(id);

    return (
        <Show when={isShown()}>
            {renderElement(
                "div",
                "field-error",
                rest,
                () => [text.sm, styles.error, fieldState?.isAcross === true && styles.below],
                {
                    id: id,
                    role: "alert" as const,
                    get children() {
                        return (
                            <Show when={content.toArray().length === 0} fallback={content()}>
                                <Show when={messages().length > 1} fallback={messages()[0]}>
                                    <ul {...style.attrs(styles.errors)}>
                                        <For each={messages()}>
                                            {(message) => <li>{message}</li>}
                                        </For>
                                    </ul>
                                </Show>
                            </Show>
                        );
                    },
                },
            )}
        </Show>
    );
}

/** The properties of what a field shows of a value someone else set. */
export type FieldConflictProperties = Omit<FieldElementProperties<HTMLDivElement>, "children"> & {
    /** Write their value, by default as it is where it is text or a number. */
    readonly children?: (value: unknown) => JSX.Element;
};

/** Render what someone else set the field's value to meanwhile, to take or to leave. */
export function FieldConflict(properties: FieldConflictProperties): JSX.Element {
    // write their value
    const locale = useLocale();
    const fieldState = useFieldState();
    const value = fieldState?.value;
    const rest = omit(properties, "children");
    const write = (theirs: unknown): JSX.Element =>
        properties.children?.(theirs) ??
        (typeof theirs === "number"
            ? locale().number(theirs)
            : typeof theirs === "string"
              ? theirs
              : "");

    // describe the field's control while there is something to show
    const id = createUniqueId();
    fieldState?.describe(id, () => value?.conflict() !== undefined);

    return (
        <Show when={value?.conflict()}>
            {(conflict) =>
                renderElement("div", "field-conflict", rest, [text.sm, styles.conflict], {
                    id: id,
                    role: "status" as const,
                    get children() {
                        return (
                            <>
                                <span>
                                    {locale().render(t.context("title")`Changed meanwhile:`)}{" "}
                                    <b>{write(conflict().value)}</b>
                                </span>
                                <Button size="sm" variant="outline" onClick={() => value?.take()}>
                                    {locale().render(t.context("action")`Use this`)}
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => value?.keep()}>
                                    {locale().render(t.context("action")`Use mine`)}
                                </Button>
                            </>
                        );
                    },
                })
            }
        </Show>
    );
}

/** Report whether an element is a control the browser checks. */
function isCheckable(
    element: unknown,
): element is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
    return (
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
    );
}

/** The properties of a fieldset, the native element's attributes included. */
export interface FieldSetProperties extends FieldElementProperties<HTMLFieldSetElement> {
    /** The size of its fields, that of the fields around by default. */
    readonly size?: FieldSize | undefined;
}

/** Render a fieldset that groups related fields, at its own size or that of the fields around. */
export function FieldSet(properties: FieldSetProperties): JSX.Element {
    // take the size once, as a fieldset's fields keep theirs
    const around = useFieldSize();
    const fieldSize = untrack(() => properties.size) ?? around;

    return (
        <FieldSizeContext value={fieldSize}>
            <FieldSetContext value={true}>
                {renderElement(
                    "fieldset",
                    "field-set",
                    omit(properties, "size"),
                    [styles.set, sizes[fieldSize].set],
                    { "data-size": fieldSize },
                )}
            </FieldSetContext>
        </FieldSizeContext>
    );
}

/** Render the legend of a fieldset as a heading or a label. */
export const FieldLegend = defineComponent({
    name: "fieldLegend",
    properties: FIELD_LEGEND_PROPERTIES,
    render(
        properties: RenderProperties<FieldLegendAttributes, typeof FIELD_LEGEND_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "variant");
        const fieldSize = useFieldSize();

        return renderElement(
            "legend",
            "field-legend",
            rest,
            () => [legends[fieldSize][properties.variant], styles.legend, sizes[fieldSize].legend],
            {
                get "data-variant"() {
                    return properties.variant;
                },
            },
        );
    },
});

/** The properties of a legend, its native attributes included. */
export type FieldLegendProperties = ComponentProperties<typeof FieldLegend>;

/** Render an action at the end of a legend's or header's line, such as a button that resets. */
export function FieldAction(properties: FieldElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "field-action", properties, styles.action);
}

/** Render a field's label line: its label, then its actions at the end. */
export function FieldHeader(properties: FieldElementProperties<HTMLDivElement>): JSX.Element {
    // size the line as a row's first cell, where a dense field's grid leaves it to its column
    const fieldState = useFieldState();
    const fieldSize = useFieldSize();

    return (
        <FieldHeaderContext value={true}>
            {renderElement("div", "field-header", properties, [
                styles.header,
                fieldState?.isAcross === true && fieldSize === "default" && styles.across,
            ])}
        </FieldHeaderContext>
    );
}

/** The properties of a group of fields, the native element's attributes included. */
export interface FieldGroupProperties extends FieldElementProperties<HTMLDivElement> {
    /** How many equal columns its fields lie in side by side, a single stack without. */
    readonly columns?: 1 | 2 | 3 | undefined;
}

/** Render a stack of fields, or a grid of equal columns, that responsive fields measure. */
export function FieldGroup(properties: FieldGroupProperties): JSX.Element {
    const fieldSize = useFieldSize();

    return renderElement("div", "field-group", omit(properties, "columns"), () => {
        const count = properties.columns;

        return [
            styles.group,
            sizes[fieldSize].group,
            count !== undefined && [styles.columns, columns[count], sizes[fieldSize].columns],
        ];
    });
}

/** Render a column beside a control with its label and description. */
export function FieldContent(properties: FieldElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "field-content", properties, styles.content);
}

/** Render the title of a field as text instead of a label. */
export function FieldTitle(properties: FieldElementProperties<HTMLDivElement>): JSX.Element {
    const fieldState = useFieldState();

    return renderElement("div", "field-label", properties, () => [
        text.sm,
        styles.title,
        fieldState?.isDisabled() === true && state.inert,
    ]);
}

/** Render a line between fields, with optional text in its middle. */
export function FieldSeparator(properties: FieldElementProperties<HTMLDivElement>): JSX.Element {
    const rest = omit(properties, "children");
    const content = children(() => properties.children);

    return renderElement("div", "field-separator", rest, [text.xs, styles.separator], {
        get "data-content"() {
            return content.toArray().length > 0 ? "" : undefined;
        },
        get children() {
            return (
                <>
                    <Separator xstyle={styles.line} />
                    <Show when={content.toArray().length > 0}>
                        <span
                            data-slot="field-separator-content"
                            {...style.attrs(styles.separatorContent)}
                        >
                            {content()}
                        </span>
                    </Show>
                </>
            );
        },
    });
}
