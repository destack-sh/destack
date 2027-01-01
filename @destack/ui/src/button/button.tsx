import { autofocus } from "@destack/view/primitives/focus";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { icon, motion, space, stroke } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { contentMarker } from "../card/marker.stylex.ts";
import { button, buttonColors, buttonSizes, buttonSquares } from "@destack/theme/button";
import {
    createEffect,
    createSignal,
    type JSX,
    merge,
    omit,
    onCleanup,
    Show,
    untrack,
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
import { icons } from "../icon/icons.stylex.ts";
import { loading } from "../loader/loader.stylex.ts";

/** The variants that are clear at rest and fill under the pointer. */
const HOVER_VARIANTS: ReadonlySet<ButtonVariant> = new Set(["outline", "ghost", "quiet"]);

/** The variants with a surface, which shrink a little under a press; text-like ones stay still. */
const PRESS_VARIANTS: ReadonlySet<ButtonVariant> = new Set([
    "default",
    "destructive",
    "outline",
    "secondary",
    "ghost",
]);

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
        description: t`A quieter action on a busy screen.`,
    },
    ghost: {
        title: t.context("option")`Ghost`,
        description: t`An action in a toolbar or a row.`,
    },
    quiet: {
        title: t.context("option")`Quiet`,
        description: t`An action that adds to a list, such as a new row.`,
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
        .labeled(t.context("label")`variant`)
        .described(t`How much the button stands out among its neighbours.`)
        .default("default"),
    size: field
        .enum(SIZES)
        .labeled(t.context("label")`size`)
        .described(t`How tall the button is, and how much room its label gets.`)
        .default("default"),
    shape: field
        .enum(SHAPES)
        .labeled(t.context("label")`shape`)
        .described(t`Round suits a lone icon, such as a chat's send button.`)
        .default("default"),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Refuses presses where the action cannot run now.`)
        .default(false),
    loading: field
        .boolean()
        .labeled(t.context("label")`loading`)
        .described(t`Shows a spinner in place of the label while its action runs.`)
        .optional(),
    isIconOnly: field
        .boolean()
        .labeled(t.context("label")`icon only`)
        .described(t`Shows only the icon, and screen readers read its label.`)
        .default(false),
};

/** How long a spinner stays once it shows, in milliseconds, so it never flickers. */
const STAY = 400;

/** A spinner as it appears. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** A label as it gives way to the spinner. */
const disappear = style.keyframes({
    from: { opacity: 1 },
    to: { opacity: 0 },
});

/** The styles every button shares. */
const styles = style.create({
    // set the icon at the theme's size
    icon: {
        [icons.size]: icon.base,
    },
    // fill a row of its card or section
    row: {
        inlineSize: {
            default: "100%",
            [style.when.ancestor(":is(*)", contentMarker)]:
                `calc(100% + 2 * (${space[4]} + ${stroke.border}))`,
        },
        marginInline: {
            default: null,
            [style.when.ancestor(":is(*)", contentMarker)]:
                `calc(-1 * (${space[4]} + ${stroke.border}))`,
        },
        justifyContent: "flex-start",
        gap: space[2],
        paddingInline: space[4],
    },
    busy: {
        position: "relative",
        cursor: { default: null, ":is([aria-busy=true])": "progress" },
        // dim it while disabled as every control does, but not while its action runs
        opacity: {
            default: null,
            ":is(:disabled, [aria-disabled=true]):not([aria-busy=true])": 0.5,
        },
    },
    // fill the button with the label
    label: {
        display: "inherit",
        flexDirection: "inherit",
        flexGrow: 1,
        minInlineSize: 0,
        alignItems: "inherit",
        justifyContent: "inherit",
        gap: "inherit",
    },
    // hide the label as the spinner shows, once the action takes a while
    hidden: {
        animationName: disappear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: loading.delay,
        animationFillMode: "both",
    },
    spinner: {
        position: "absolute",
        inset: 0,
        display: "grid",
        placeItems: "center",
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: loading.delay,
        animationFillMode: "both",
    },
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
        PRESS_VARIANTS.has(look.variant) && state.press,
        HOVER_VARIANTS.has(look.variant) && state.hover,
        button.base,
        styles.icon,
        buttonColors[look.variant],
        buttonSizes[look.size],
        look.variant === "link" && button.flush,
        look.variant === "quiet" && !look.isIconOnly && styles.row,
        look.shape === "round" && button.round,
        look.isIconOnly && buttonSquares[look.size],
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
            // join the button to its neighbours in a button group
            const join = useJoin();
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

            // spin while its action runs, the loading delay hiding quick work
            const { clock } = useEnvironment();
            const [isShown, setShown] = createSignal(false, { ownedWrite: true });
            const isSpinning = (): boolean => isBusy() || isShown();
            let timer: number | undefined;
            let shownAt: number | undefined;
            const stop = (): void => {
                shownAt = undefined;
                setShown(false);
            };
            if (isWaiting) {
                createEffect(isBusy, (isRunning) => {
                    clock.clearTimeout(timer);

                    // stop a shown spinner once it stayed a while
                    if (!isRunning && shownAt !== undefined) {
                        const since = clock.now() - shownAt;
                        timer = clock.setTimeout(stop, Math.max(STAY - since, 0));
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

            // focus an autofocused button once settled
            const focus = autofocus();

            // mark the part and give it its styles with the caller's last, a tooltip's attributes first
            const pressable = (attributes: RenderAttributes): JSX.Element =>
                renderElement(
                    "button",
                    "button",
                    merge(
                        untrack(() => properties.render) === undefined
                            ? { type: "button" as const }
                            : {},
                        mergeProperties(attributes, rest),
                        isWaiting ? { onClick: click } : {},
                    ),
                    () => [buttonVariants(properties), isWaiting && styles.busy, join()],
                    {
                        ref: focus,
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
                                        <span
                                            {...style.attrs(styles.spinner)}
                                            onAnimationStart={() => {
                                                shownAt = clock.now();
                                                setShown(true);
                                            }}
                                        >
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

            // name an icon by its label in a hint
            return (
                <Hint text={properties.isIconOnly ? properties["aria-label"] : undefined}>
                    {pressable}
                </Hint>
            );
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
