import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    motion,
    radius,
    size,
    space,
    stroke,
    weight,
    swatch,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    createContext,
    createEffect,
    createSignal,
    type JSX,
    merge,
    omit,
    onCleanup,
    Show,
    untrack,
    useContext,
    useEnvironment,
} from "@destack/view";
import {
    type ComponentProperties,
    type DeclaredProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { field } from "@destack/object";
import { t } from "@destack/locale";
import {
    mergeProperties,
    type RenderAttributes,
    type Render,
    renderElement,
} from "../render/index.ts";
import { Hint } from "../tooltip/index.ts";
import { useJoin } from "../join/index.ts";
import { Spinner } from "../spinner/index.ts";
import { spinner } from "../spinner/spinner.stylex.ts";
import { icons } from "../icon/icons.stylex.ts";
import { header } from "../header/container.stylex.ts";

/** The variants that are clear at rest and fill under the pointer. */
const HOVER_VARIANTS: ReadonlySet<ButtonVariant> = new Set(["outline", "ghost"]);

/** The looks of a button, from most to least prominent, each with the case it suits. */
const VARIANTS = {
    default: {
        title: t.context("option")`Default`,
        description: t`The one main action of a place.`,
    },
    destructive: {
        title: t.context("option")`Destructive`,
        description: t`An action that deletes or cannot be undone.`,
    },
    outline: {
        title: t.context("option")`Outline`,
        description: t`A second action beside the main one.`,
    },
    secondary: {
        title: t.context("option")`Secondary`,
        description: t`A quieter action on a busy surface.`,
    },
    ghost: {
        title: t.context("option")`Ghost`,
        description: t`An action in a toolbar or a row.`,
    },
    link: {
        title: t.context("option")`Link`,
        description: t`An action that reads as text in its line.`,
    },
};

/** The heights and paddings of a button. */
const SIZES = {
    sm: { title: t.context("option")`Small` },
    default: { title: t.context("option")`Default` },
    lg: { title: t.context("option")`Large` },
};

/** The corners of a button. */
const SHAPES = {
    default: { title: t.context("option")`Default` },
    round: { title: t.context("option")`Round` },
};

/** The properties people change in a button's controls and inspector. */
const BUTTON_PROPERTIES = {
    variant: field
        .enum(VARIANTS)
        .labeled(t.context("label")`Variant`)
        .described(t`How much the button stands out among its neighbours.`)
        .default("default"),
    size: field
        .enum(SIZES)
        .labeled(t.context("label")`Size`)
        .described(t`How tall the button is, and how much room its label gets.`)
        .default("default"),
    shape: field
        .enum(SHAPES)
        .labeled(t.context("label")`Shape`)
        .described(t`Round suits a lone icon, such as a chat's send button.`)
        .default("default"),
    disabled: field
        .boolean()
        .labeled(t.context("label")`Disabled`)
        .described(t`Refuses presses where the action cannot run now.`)
        .default(false),
    loading: field
        .boolean()
        .labeled(t.context("label")`Loading`)
        .described(t`Shows a spinner in place of the label while its action runs.`)
        .optional(),
    isIconOnly: field
        .boolean()
        .labeled(t.context("label")`Icon only`)
        .described(t`Shows only the icon, square, named by its label for assistive technology.`)
        .default(false),
};

/** How long a spinner stays once it shows, in milliseconds, so it never flickers. */
const STAY = 400;

/** A spinner as it appears. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The styles every button shares. */
const styles = style.create({
    // lay out the icon and words, the icon at the theme's size
    button: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
        verticalAlign: "middle",
        alignItems: "center",
        justifyContent: "center",
        gap: space[2],
        borderWidth: stroke.border,
        borderColor: "transparent",
        borderRadius: radius[3],
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
        cursor: "pointer",
        transitionProperty:
            "color, background-color, border-color, outline-color, opacity, transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    round: {
        borderRadius: radius.full,
    },
    // set a link in the line it sits in, as text
    flush: {
        height: "auto",
        paddingInline: 0,
        verticalAlign: "baseline",
    },
    busy: {
        position: "relative",
        cursor: { default: null, ":is([aria-busy=true])": "progress" },
        // dim it while disabled as every control does, but not while its action runs
        opacity: {
            default: null,
            ":is(:disabled, [aria-disabled=true])": 0.5,
            ":is([aria-busy=true])": 1,
        },
    },
    label: {
        display: "inherit",
        alignItems: "inherit",
        justifyContent: "inherit",
        gap: "inherit",
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    hidden: {
        opacity: 0,
    },
    spinner: {
        position: "absolute",
        inset: 0,
        display: "grid",
        placeItems: "center",
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationFillMode: "both",
    },
});

/** The colors of each variant. */
const variants = style.create({
    default: {
        backgroundColor: {
            default: swatch.accentSolid,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${swatch.accentSolid} 90%, transparent)`,
            },
        },
        color: swatch.accentLabel,
    },
    destructive: {
        backgroundColor: {
            default: swatch.destructiveSolid,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${swatch.destructiveSolid} 90%, transparent)`,
            },
        },
        color: swatch.destructiveLabel,
        outlineColor: `color-mix(in oklab, ${swatch.destructiveSolid} 40%, transparent)`,
    },
    outline: {
        color: color.foreground,
        borderColor: color.input,
    },
    secondary: {
        backgroundColor: {
            default: color.muted,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${color.muted} 80%, transparent)`,
            },
        },
        color: color.foreground,
    },
    ghost: {
        color: color.foreground,
    },
    link: {
        backgroundColor: "transparent",
        color: swatch.accentText,
        textDecoration: {
            default: "none",
            ":hover": { default: null, [media.hover]: "underline" },
        },
        textUnderlineOffset: "0.25em",
    },
});

/** The inline padding of each size, the border counted inside it. */
const PADDINGS = {
    sm: `calc(${space[2]} - ${stroke.border})`,
    default: `calc(${space[3]} - ${stroke.border})`,
    lg: `calc(${space[4]} - ${stroke.border})`,
};

/** The height and padding of each size. */
const sizes = style.create({
    sm: { height: size[1], paddingInline: PADDINGS.sm },
    default: { height: size[2], paddingInline: PADDINGS.default },
    lg: { height: size[3], paddingInline: PADDINGS.lg },
});

/** A button that shows an icon, which alone stays where its words do not fit. */
const ICONED = ":has([data-slot=icon])";

/** Whether the buttons inside show only their icon where their header is narrow. */
export const CompactContext = createContext(false);

/** The square of each size where the header is narrow, the words clipped after the icon. */
const compacts = style.create({
    sm: {
        width: { default: null, [ICONED]: { default: null, [header.narrow]: size[1] } },
        paddingInline: {
            default: PADDINGS.sm,
            [ICONED]: {
                default: PADDINGS.sm,
                [header.narrow]: `calc((${size[1]} - ${icon.base}) / 2 - ${stroke.border})`,
            },
        },
        justifyContent: {
            default: "center",
            [ICONED]: { default: "center", [header.narrow]: "start" },
        },
        overflow: { default: null, [ICONED]: { default: null, [header.narrow]: "clip" } },
    },
    default: {
        width: { default: null, [ICONED]: { default: null, [header.narrow]: size[2] } },
        paddingInline: {
            default: PADDINGS.default,
            [ICONED]: {
                default: PADDINGS.default,
                [header.narrow]: `calc((${size[2]} - ${icon.base}) / 2 - ${stroke.border})`,
            },
        },
        justifyContent: {
            default: "center",
            [ICONED]: { default: "center", [header.narrow]: "start" },
        },
        overflow: { default: null, [ICONED]: { default: null, [header.narrow]: "clip" } },
    },
    lg: {
        width: { default: null, [ICONED]: { default: null, [header.narrow]: size[3] } },
        paddingInline: {
            default: PADDINGS.lg,
            [ICONED]: {
                default: PADDINGS.lg,
                [header.narrow]: `calc((${size[3]} - ${icon.base}) / 2 - ${stroke.border})`,
            },
        },
        justifyContent: {
            default: "center",
            [ICONED]: { default: "center", [header.narrow]: "start" },
        },
        overflow: { default: null, [ICONED]: { default: null, [header.narrow]: "clip" } },
    },
});

/** The square of each size, for a button showing only its icon. */
const squares = style.create({
    sm: { width: size[1], height: size[1], paddingInline: 0 },
    default: { width: size[2], height: size[2], paddingInline: 0 },
    lg: { width: size[3], height: size[3], paddingInline: 0 },
});

/** The look of a button, from most to least prominent. */
export type ButtonVariant = keyof typeof VARIANTS;

/** The height and padding of a button. */
export type ButtonSize = keyof typeof SIZES;

/** The corners of a button. */
export type ButtonShape = keyof typeof SHAPES;

/** The properties of a button besides its declared ones: its native attributes and its part. */
export interface ButtonAttributes extends Omit<
    JSX.ButtonHTMLAttributes<HTMLButtonElement>,
    "class" | keyof typeof BUTTON_PROPERTIES
> {
    /** The part's name for styling, `button` by default. */
    readonly "data-slot"?: string;
    /** The StyleX styles applied after the button's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with the button's attributes, such as a link. */
    readonly render?: Render;
}

/** The look of a button: its variant, size, shape and whether it shows only its icon. */
type ButtonLook = Pick<
    DeclaredProperties<typeof BUTTON_PROPERTIES>,
    "variant" | "size" | "shape" | "isIconOnly"
>;

/** Return the StyleX styles of a button in its look. */
function buttonVariants(look: ButtonLook): style.Styles {
    return [
        text.sm,
        state.focus,
        state.disabled,
        state.press,
        HOVER_VARIANTS.has(look.variant) && state.hover,
        styles.button,
        variants[look.variant],
        sizes[look.size],
        look.variant === "link" && styles.flush,
        look.shape === "round" && styles.round,
        look.isIconOnly && squares[look.size],
    ];
}

/** Render a native button in a variant and size, its styles at hand for other elements. */
export const Button = Object.assign(
    defineComponent({
        name: "button",
        properties: BUTTON_PROPERTIES,
        render(
            properties: RenderProperties<ButtonAttributes, typeof BUTTON_PROPERTIES>,
        ): JSX.Element {
            // join the button to its neighbours in a button group, and show only its icon in a narrow header
            const join = useJoin();
            const isCompact = useContext(CompactContext);
            const rest = omit(
                properties,
                "variant",
                "size",
                "shape",
                "isIconOnly",
                "loading",
                "disabled",
                "children",
            );
            const isBusy = (): boolean => properties.loading === true;
            const isWaiting = untrack(() => "loading" in properties);

            // show a spinner once its action takes a while, and for a while
            const { clock } = useEnvironment();
            const [isSpinning, setSpinning] = createSignal(false, { ownedWrite: true });
            let timer: number | undefined;
            let shownAt: number | undefined;
            if (isWaiting) {
                createEffect(isBusy, (isRunning) => {
                    // wait until it takes a while, and until it stayed a while
                    clock.clearTimeout(timer);
                    const since = shownAt === undefined ? STAY : clock.now() - shownAt;
                    const wait = isRunning
                        ? Number.parseFloat(spinner.delay)
                        : Math.max(STAY - since, 0);
                    if (isRunning !== untrack(isSpinning)) {
                        timer = clock.setTimeout(() => {
                            shownAt = isRunning ? clock.now() : undefined;
                            setSpinning(isRunning);
                        }, wait);
                    }
                });
                onCleanup(() => clock.clearTimeout(timer));
            }

            // refuse clicks while its action runs, the focus staying where it is
            const click = (
                event: MouseEvent & { readonly currentTarget: HTMLButtonElement },
            ): void => {
                const told: unknown = properties.onClick;
                if (isBusy()) {
                    event.preventDefault();
                    event.stopPropagation();
                } else if (typeof told === "function") {
                    Reflect.apply(told, undefined, [event]);
                }
            };

            // mark the part and give it its styles with the caller's last, a tooltip's attributes first
            let element: HTMLElement | undefined;
            const button = (attributes: RenderAttributes): JSX.Element =>
                renderElement(
                    "button",
                    "button",
                    merge(
                        untrack(() => properties.render) === undefined
                            ? { type: "button" as const }
                            : {},
                        mergeProperties(
                            mergeProperties(attributes, {
                                ref: (shown: HTMLElement) => {
                                    element = shown;
                                },
                            }),
                            rest,
                        ),
                        isWaiting ? { onClick: click } : {},
                    ),
                    () => [
                        buttonVariants(properties),
                        isCompact && !properties.isIconOnly && compacts[properties.size],
                        isWaiting && styles.busy,
                        join(),
                    ],
                    {
                        get "data-variant"() {
                            return properties.variant;
                        },
                        get "data-size"() {
                            return properties.size;
                        },
                        get "aria-busy"() {
                            return isBusy() ? "true" : undefined;
                        },
                        get disabled() {
                            return properties.disabled ? true : undefined;
                        },
                        get "aria-disabled"() {
                            return isBusy() ? "true" : properties["aria-disabled"];
                        },
                        get children() {
                            return isWaiting ? (
                                <>
                                    <span
                                        {...style.attrs(
                                            styles.label,
                                            isSpinning() && styles.hidden,
                                        )}
                                    >
                                        {properties.children}
                                    </span>
                                    <Show when={isSpinning()}>
                                        <span {...style.attrs(styles.spinner)}>
                                            <Spinner aria-hidden="true" />
                                        </span>
                                    </Show>
                                </>
                            ) : (
                                properties.children
                            );
                        },
                    },
                );

            // tell an icon by its label in a hint, and a compact button by the words it clips
            const hint = (): JSX.HTMLAttributes<HTMLElement>["aria-label"] => {
                // tell an icon by its label
                if (properties.isIconOnly) {
                    return properties["aria-label"];
                }
                // tell a compact button by its words while it clips them to its icon
                else if (isCompact) {
                    return element !== undefined && element.scrollWidth > element.clientWidth
                        ? element.textContent.trim()
                        : "";
                }
                // leave a button with its words in view without a hint
                else {
                    return undefined;
                }
            };

            return <Hint text={hint()}>{button}</Hint>;
        },
    }),
    {
        /** Read the styles of a button, for an element that only looks like one. */
        styles: (look: Partial<ButtonLook>): style.Styles =>
            buttonVariants({ ...Button.defaults, ...look }),
    },
);

/** The properties of a button, the native button's attributes included. */
export type ButtonProperties = ComponentProperties<typeof Button>;
