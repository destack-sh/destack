import type { Clock } from "@destack/environment";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, stroke, width } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    type JSX,
    omit,
    onCleanup,
    Show,
    untrack,
    useContext,
    useEnvironment,
} from "@destack/view";
import { Hover, LongPress } from "../interaction/index.ts";
import { interactionOf, pointerTypeOf } from "../interaction/interaction.ts";
import {
    type ElementProperties,
    mergeProperties,
    type RenderAttributes,
    type Render,
    renderElement,
} from "../render/index.ts";
import { HoverPopover } from "../popover/state.ts";
import { type Anchor, Position, PositionAnchor, ANCHOR_PROPERTIES } from "../position/index.ts";
import {
    stateOf,
    OpenChange,
    type OpenChildren,
    type OpenProperties,
    type OpenReason,
    Overlay,
    TopLayer,
    type TriggerProperties,
} from "../layer/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { icons } from "../icon/icons.stylex.ts";

/** The wait before a resting pointer shows a tooltip, in milliseconds. */
const DELAY = 700;

/** The wait before a tooltip the pointer left hides, in milliseconds. */
const CLOSE_DELAY = 100;

/** The time after a tooltip hides in which the next one shows at once, in milliseconds. */
const TIMEOUT = 300;

/** What closes and gives the focus back to its trigger. */
const POPUP = "[popover], dialog";

/** The widest a tooltip grows before its text wraps, 320px. */
const WIDTH = width.tooltip;

/** The properties people change in a tooltip's controls and inspector. */
const TOOLTIP_CONTENT_PROPERTIES = {
    side: ANCHOR_PROPERTIES.side.default("top"),
    align: ANCHOR_PROPERTIES.align.default("center"),
};

/** A tooltip: a hover popover that shows at once and without motion while its group is warm. */
export class TooltipState<Payload = unknown> extends HoverPopover<Payload> {
    /** Whether the tooltip shows without motion: warm, or opened by the keyboard. */
    readonly isInstant: Accessor<boolean>;
    /** The group the tooltip shows and hides in. */
    readonly #group: TooltipGroup;
    /** The clock the group's warmth is read on. */
    readonly #clock: Clock;
    /** Set whether the tooltip shows without motion. */
    readonly #setInstant: (isInstant: boolean) => void;

    /** Create a tooltip of the nearest group, waiting the group's delay on the page's clock. */
    constructor(options: TooltipOptions = {}) {
        // wait the group's delay, none while it is warm
        const group = useContext(TooltipGroupContext);
        const { clock } = useEnvironment();
        super(
            options,
            () => group.delayOf(options.delay, clock.now()),
            () => options.closeDelay ?? group.closeDelay,
        );
        this.#group = group;
        this.#clock = clock;
        const [isInstant, setInstant] = createSignal(false);
        this.isInstant = isInstant;
        this.#setInstant = setInstant;

        // count the tooltip in its group as it shows and hides
        createEffect(this.isOpen, (isShown, wasShown) => {
            group.follow(isShown, wasShown, clock.now());
        });
    }

    /** Leave the content to the group, which says whether a tooltip moves. */
    override mark(): void {}

    /** Open after the delay, at once and without motion while the group is warm. */
    override openLater(change?: OpenChange<Payload>): void {
        this.#setInstant(this.#group.isWarm(this.#clock.now()));
        super.openLater(change);
    }

    /** Open now, without motion where asked, as when the keyboard reaches the trigger. */
    override open(change?: OpenChange<Payload>, isImmediate = false): void {
        if (isImmediate) {
            this.#setInstant(true);
        }
        super.open(change);
    }
}

/** The tooltip of the nearest tooltip root, null outside one. */
export const TooltipContext = createContext<TooltipState | null>(null);

/** The tooltips that show one after another without waiting, after the last one hid. */
export class TooltipGroup {
    /** The wait before a resting pointer shows a tooltip of the group, in milliseconds. */
    readonly delay: number;
    /** The wait before a tooltip of the group the pointer left hides, in milliseconds. */
    readonly closeDelay: number;
    /** The time after a tooltip hides in which the next one shows at once, in milliseconds. */
    readonly timeout: number;
    /** The number of the group's tooltips on screen. */
    #shown: number;
    /** When the last of the group's tooltips hid. */
    #hiddenAt: number;

    /** Create a group that waits a delay, skipped for a while after a tooltip hides. */
    constructor(delay: number, closeDelay: number, timeout: number) {
        // start cold with no tooltip shown
        this.delay = delay;
        this.closeDelay = closeDelay;
        this.timeout = timeout;
        this.#shown = 0;
        this.#hiddenAt = Number.NEGATIVE_INFINITY;
    }

    /** Report whether a tooltip of the group showed a moment ago, so the next shows at once. */
    isWarm(now: number): boolean {
        return this.#shown > 0 || now - this.#hiddenAt < this.timeout;
    }

    /** Return the wait before a tooltip shows at a time. */
    delayOf(own: number | undefined, now: number): number {
        return this.isWarm(now) ? 0 : (own ?? this.delay);
    }

    /** Count a tooltip showing or hiding at a time. */
    follow(isShown: boolean, wasShown: boolean | undefined, now: number): void {
        if (isShown) {
            this.#shown += 1;
        } else if (wasShown === true) {
            this.#shown -= 1;
            this.#hiddenAt = now;
        }
    }
}

/** The group of the nearest tooltip provider, one group for the page outside one. */
const TooltipGroupContext = createContext<TooltipGroup>(
    new TooltipGroup(DELAY, CLOSE_DELAY, TIMEOUT),
);

/** The properties of a tooltip provider. */
export interface TooltipProviderProperties {
    /** The wait before a resting pointer shows a tooltip in milliseconds, 700 by default. */
    readonly delay?: number;
    /** The wait before a tooltip the pointer left hides in milliseconds, 100 by default. */
    readonly closeDelay?: number;
    /** The time after a tooltip hides in which the next one shows at once. */
    readonly timeout?: number;
    /** The tooltips the group includes. */
    readonly children?: JSX.Element;
}

/** Group the tooltips inside, so moving from one trigger to the next shows its tooltip at once. */
export function TooltipProvider(properties: TooltipProviderProperties): JSX.Element {
    const group = new TooltipGroup(
        properties.delay ?? DELAY,
        properties.closeDelay ?? CLOSE_DELAY,
        properties.timeout ?? TIMEOUT,
    );

    return <TooltipGroupContext value={group}>{properties.children}</TooltipGroupContext>;
}

/** The styles of a tooltip. */
const styles = style.create({
    // start icons at the text's size and wrap words again, as a layer of its own wherever it opens from
    content: {
        [icons.size]: "1em",
        whiteSpace: "normal",
        outlineStyle: { default: "none", [media.forcedColors]: "solid" },
        outlineWidth: stroke.border,
        // set its text and the keys that run it in a row, while it shows
        display: { default: null, ":popover-open": "flex" },
        alignItems: "center",
        gap: space[2],
        width: "fit-content",
        maxWidth: `min(${WIDTH}, 100vw - 2 * ${space[1]})`,
        inset: "auto",
        paddingBlock: space[1],
        paddingInline: space[3],
        borderRadius: radius[3],
        backgroundColor: color.foreground,
        color: color.inverse,
        // mute text and fill keys against the inverted ground
        [color.mutedForeground]: `color-mix(in oklab, ${color.inverse} 80%, transparent)`,
        [color.selected]: `color-mix(in oklab, ${color.inverse} 18%, transparent)`,
        textWrap: "balance",
        overflowWrap: "anywhere",
    },
    instant: {
        transitionDuration: "0s",
    },
});

/** How a tooltip opens. */
export interface TooltipOptions extends OpenProperties {
    /** The wait before a resting pointer shows the tooltip, in milliseconds. */
    readonly delay?: number;
    /** The wait before a tooltip the pointer left hides, in milliseconds. */
    readonly closeDelay?: number;
}

/** The properties of a tooltip root, its open state included. */
export interface TooltipProperties<Payload = unknown> extends TooltipOptions {
    /** The tooltip that triggers elsewhere open, which holds the open state in the root's place. */
    readonly state?: TooltipState<Payload>;
    /** The trigger and content, or what it shows for the trigger it opened from. */
    readonly children?: OpenChildren<Payload>;
}

/** The properties of a tooltip's trigger, a native button's attributes included. */
export type TooltipTriggerProperties<Payload = unknown> = ElementProperties &
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "style"> &
    TriggerProperties<Payload, TooltipState<Payload>>;

/** The properties of a tooltip's content besides its declared ones: its anchor and gap. */
export interface TooltipContentAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class"
> {
    /** What it is placed beside in place of its trigger: an element, or a box in the viewport. */
    readonly anchor?: Anchor | undefined;
    /** The gap from the trigger in pixels, 4 by default. */
    readonly sideOffset?: number;
    /** The StyleX styles applied after the tooltip's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** Read the tooltip of the nearest tooltip root, refusing elements outside one. */
export function useTooltip(): TooltipState {
    const tooltip = useContext(TooltipContext);
    if (tooltip === null) {
        throw new TypeError("tooltip elements need a tooltip root around them");
    }

    return tooltip;
}

/** Connect a trigger to the tooltip that describes it. */
export function Tooltip<Payload = unknown>(properties: TooltipProperties<Payload>): JSX.Element {
    // take the caller's tooltip, else one of its own
    const tooltip = stateOf(properties, () => new TooltipState<Payload>(properties));

    return (
        <TooltipContext value={tooltip}>{tooltip.state.render(properties.children)}</TooltipContext>
    );
}

/** Report whether a popup that closed gave the focus back, rather than the keyboard moving it. */
function isReturned(event: FocusEvent & { readonly currentTarget: HTMLElement }): boolean {
    const { currentTarget, relatedTarget } = event;
    const popup = relatedTarget instanceof Element ? relatedTarget.closest(POPUP) : null;

    return popup !== null && !popup.contains(currentTarget);
}

/** Render the element that opens a tooltip. */
export function TooltipTrigger<Payload = unknown>(
    properties: TooltipTriggerProperties<Payload>,
): JSX.Element {
    // show its root's tooltip, or the one it is given from elsewhere
    const given = untrack(() => properties.state);
    const tooltip = given ?? useTooltip();
    const rest = omit(properties, "state", "payload");
    let element: HTMLElement | undefined;
    const change = (reason: OpenReason, target: HTMLElement, event?: Event) =>
        new OpenChange(reason, event, { element: target, payload: properties.payload });
    onCleanup(() => given?.drop(element));

    // open the tooltip on hover after its delay, and on focus at once
    let isPressed = false;
    let point: { readonly x: number; readonly y: number } | undefined;
    const hover = new Hover({
        onHoverStart: ({ target, x, y }) => {
            // stay closed where the pointer pressed
            if (point?.x !== x || point.y !== y) {
                tooltip.openLater(change("trigger-hover", target));
            }
        },
        onHoverEnd: (event) => {
            isPressed = false;
            tooltip.leave(event);
        },
    });

    // open the tooltip on a long press
    const press = new LongPress(
        {
            pointerType: "touch",
            isDisabled: () =>
                element?.hasAttribute("aria-label") !== true ||
                element.closest("[data-context-menu]") !== null,
            onLongPress: ({ target, pressed }) =>
                tooltip.open(change("trigger-press", target, pressed)),
        },
        useEnvironment().clock,
    );

    return renderElement(
        "button",
        "tooltip-trigger",
        rest,
        [],
        mergeProperties(mergeProperties(hover.attributes(), press.attributes()), {
            type: "button" as const,
            get "data-popup-open"() {
                return tooltip.state.isFrom(element) ? "" : undefined;
            },
            get "aria-describedby"() {
                // point at the tooltip only while it is on the page
                return tooltip.state.isPresent() &&
                    (given === undefined || tooltip.state.isFrom(element))
                    ? tooltip.id
                    : undefined;
            },
            ref: (target: HTMLElement) => {
                element = target;
                if (given === undefined) {
                    tooltip.setTrigger(target);
                }
            },
            onFocus: (event: FocusEvent & { readonly currentTarget: HTMLElement }) => {
                // show a tooltip the keyboard reaches at once and without motion
                const target = event.currentTarget;
                if (!isPressed && !isReturned(event) && target.matches(":focus-visible")) {
                    tooltip.open(change("trigger-focus", target, event), true);
                }
            },
            onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
                // close the tooltip at the point of the press
                const { x, y } = interactionOf(
                    "press",
                    pointerTypeOf(event),
                    event.currentTarget,
                    event,
                    false,
                );
                point = { x, y };
                isPressed = true;
                tooltip.close(new OpenChange("trigger-press", event));
            },
            onPointerUp: () => (isPressed = false),
            onPointerCancel: () => (isPressed = false),
            onBlur: (event: FocusEvent) => tooltip.close(new OpenChange("focus-out", event)),
            onKeyDown: (event: KeyboardEvent) => {
                // dismiss the tooltip on Escape
                if (event.key === "Escape") {
                    tooltip.close(new OpenChange("escape-key", event));
                }
            },
        }),
    );
}

/** Render the text that describes its trigger, in the top layer beside it. */
export const TooltipContent = defineComponent({
    name: "tooltipContent",
    properties: TOOLTIP_CONTENT_PROPERTIES,
    render(
        properties: RenderProperties<TooltipContentAttributes, typeof TOOLTIP_CONTENT_PROPERTIES>,
    ): JSX.Element {
        // render the content only while the tooltip is on the page, as most never open
        const tooltip = useTooltip();

        return (
            <Show when={tooltip.state.isPresent()}>
                <TooltipBody {...properties} />
            </Show>
        );
    },
});

/** Render a tooltip's content while it is on the page: shown, then hidden as it leaves. */
function TooltipBody(
    properties: RenderProperties<TooltipContentAttributes, typeof TOOLTIP_CONTENT_PROPERTIES>,
): JSX.Element {
    // read the tooltip and its placement
    const tooltip = useTooltip();
    const isInstant = tooltip.isInstant;
    const { scheduler } = useEnvironment();
    const rest = omit(properties, "anchor", "side", "align", "sideOffset");

    // show and hide the tooltip as it opens and closes
    createEffect(tooltip.isOpen, (isOpen) => untrack(() => tooltip.sync(isOpen)));

    // leave the tooltip open while a pointer rests on it
    const hover = new Hover({
        onHoverStart: () => tooltip.open(),
        onHoverEnd: () => tooltip.closeLater(new OpenChange("trigger-hover")),
    });

    return (
        <Overlay state={tooltip.state}>
            <PositionAnchor
                anchor={properties.anchor}
                onAnchor={(element) => tooltip.setAnchor(element)}
            />
            {renderElement(
                "div",
                "tooltip-content",
                rest,
                () => [
                    text.xs,
                    styles.content,
                    Position.beside(properties.side, properties.align),
                    Position.offset(properties.side, properties.sideOffset),
                    isInstant() && styles.instant,
                ],
                mergeProperties(hover.attributes(), {
                    id: tooltip.id,
                    popover: "hint" as const,
                    role: "tooltip" as const,
                    get "data-open"() {
                        return tooltip.isOpen() ? "" : undefined;
                    },
                    get "data-closed"() {
                        return tooltip.isOpen() ? undefined : "";
                    },
                    get "data-instant"() {
                        return isInstant() ? "" : undefined;
                    },
                    get "data-side"() {
                        return properties.side;
                    },
                    get "data-align"() {
                        return properties.align;
                    },
                    ref: (element: HTMLElement) => {
                        TopLayer.of(element).watch(element, scheduler);
                        tooltip.setContent(element);
                    },
                    onToggle: (event: ToggleEvent & { readonly currentTarget: HTMLElement }) => {
                        // follow the platform, then leave the page once hidden
                        tooltip.follow(event);
                        if (event.newState === "closed") {
                            tooltip.state.unmount(event.currentTarget);
                        }
                    },
                }),
            )}
        </Overlay>
    );
}

/** The properties of a tooltip's content, the native element's attributes included. */
export type TooltipContentProperties = ComponentProperties<typeof TooltipContent>;

/** Render a control with a hint: a tooltip saying its text, the control its trigger. */
export function Hint(properties: {
    /** What the hint says, the control's label, none for a control without one. */
    readonly text: JSX.HTMLAttributes<HTMLElement>["aria-label"];
    /** Render the control with the trigger's attributes, none where it has no hint. */
    readonly children: (attributes: RenderAttributes) => JSX.Element;
}): JSX.Element {
    // leave a control without text, or one a tooltip around already triggers, as it is
    const isTriggering = useContext(TooltipContext) !== null;
    if (isTriggering || untrack(() => properties.text) === undefined) {
        return properties.children({});
    }

    return (
        <Tooltip>
            <TooltipTrigger render={(attributes) => properties.children(attributes)} />
            <TooltipContent>{properties.text}</TooltipContent>
        </Tooltip>
    );
}
