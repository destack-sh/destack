import { t } from "@destack/locale";
import { field } from "@destack/object";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, weight, width } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    Boundary,
    createContext,
    createEffect,
    createSignal,
    createUniqueId,
    flush,
    isHydrating,
    isServer,
    type JSX,
    omit,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { OverlayFailure } from "../boundary/index.ts";
import { transition } from "@destack/theme/motion";
import { tabbablesIn } from "../focus/index.ts";
import {
    stateOf,
    Dismissal,
    OpenChange,
    type OpenChildren,
    OpenContext,
    type OpenProperties,
    OpenState,
    type OpenTrigger,
    Overlay,
    TopLayer,
    type TriggerProperties,
} from "../layer/index.ts";
import { Timeout } from "@destack/view/primitives/timer";
import { type HoverEvent, SafePolygon } from "../interaction/index.ts";
import { type Anchor, Position, PositionAnchor, ANCHOR_PROPERTIES } from "../position/index.ts";
import { contentOr, type ElementProperties, renderElement, type Render } from "../render/index.ts";
import { Icon } from "../icon/index.ts";
import { Viewport } from "./viewport.ts";
import { CollectionBuilder } from "../collection/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { icons } from "../icon/icons.stylex.ts";

/** The properties people change in a popover's controls and inspector. */
const POPOVER_CONTENT_PROPERTIES = {
    side: ANCHOR_PROPERTIES.side.default("bottom"),
    align: ANCHOR_PROPERTIES.align.default("center"),
    width: field
        .enum({
            fixed: {
                title: t.context("option")`Fixed`,
                description: t`As wide as a form, whatever it holds.`,
            },
            fit: {
                title: t.context("option")`Fit`,
                description: t`As wide as what it holds, such as a few controls.`,
            },
        })
        .labeled(t.context("label")`width`)
        .described(t`Whether the popover keeps a form's width or fits what it holds.`)
        .default("fixed"),
    popover: field
        .enum({
            auto: {
                title: t.context("option")`Auto`,
                description: t`Takes the focus, and closes on Escape or a press outside.`,
            },
            manual: {
                title: t.context("option")`Manual`,
                description: t`Leaves the focus where it is, and closes only when its owner closes it.`,
            },
            hint: {
                title: t.context("option")`Hint`,
                description: t`Leaves the focus where it is, and closes on Escape or a press outside.`,
            },
        })
        .labeled(t.context("label")`popover`)
        .described(t`How it takes the focus and closes, as the popover attribute says.`)
        .default("auto"),
};

/** The popover of the nearest popover root, null outside one. */
const PopoverContext = createContext<PopoverState | null>(null);

/** The styles every popover shares. */
const styles = style.create({
    // hug a few controls, as a bar beside selected words does
    fit: {
        width: "fit-content",
        padding: space.popupInset,
    },
    content: {
        outlineStyle: "none",
        // set its own text and icons, as its element inherits from wherever it sits in the page
        textAlign: "start",
        [icons.size]: "1em",
        width: width.popover,
        maxWidth: `calc(100vw - 2 * ${space[1]})`,
        maxHeight: `calc(100dvh - 2 * ${space[1]})`,
        overflowWrap: "anywhere",
        inset: "auto",
        padding: space.surfaceInset,
    },
    modal: {
        "::backdrop": {
            backgroundColor: "transparent",
        },
    },
    header: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        marginBlockEnd: { default: space[3], ":last-child": 0 },
    },
    footer: {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: space[2],
        marginBlockStart: space[3],
    },
    title: {
        fontWeight: weight.medium,
    },
    // a quiet button in the corner, beside the title, as dialogs place their close button
    close: {
        position: "absolute",
        insetBlockStart: space[2],
        insetInlineEnd: space[2],
        display: "inline-grid",
        placeItems: "center",
        width: space[6],
        height: space[6],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
        },
        color: color.mutedForeground,
        cursor: "pointer",
    },
    description: {
        color: color.mutedForeground,
    },
    viewport: {
        position: "relative",
        overflow: "clip",
    },
});

/** The open state of a popover, controlled or its own, and the elements that show it. */
export class PopoverState<Payload = unknown> {
    /** The id of the popover element. */
    readonly id: string;
    /** Whether the popover is open. */
    readonly isOpen: Accessor<boolean>;
    /** Whether the page behind the open popover is inert. */
    readonly isModal: Accessor<boolean>;
    /** Whether a title labels the popover in place of its trigger. */
    readonly isTitled: Accessor<boolean>;
    /** Whether a description describes the popover. */
    readonly isDescribed: Accessor<boolean>;
    /** The open state, and the trigger it opened from. */
    readonly state: OpenState<Payload>;
    /** Why the platform closes the popover. */
    readonly #dismissal: Dismissal;
    /** The titles on screen. */
    readonly #titles: CollectionBuilder<string>;
    /** The descriptions on screen. */
    readonly #descriptions: CollectionBuilder<string>;
    /** The element the popover is placed beside in place of its trigger. */
    #anchor: HTMLElement | undefined;
    /** The popover element. */
    #content: HTMLElement | undefined;
    /** The focused element as the platform hid the popover. */
    #focused: HTMLElement | undefined;
    /** Whether the popover element is in the top layer. */
    #isShown: boolean;
    /** Stop placing the shown popover beside its trigger. */
    #unplace: () => void;
    /** Stop placing a modal popover. */
    #unplaceModal: () => void;
    /** The content that slides as the popover moves, undefined without a viewport. */
    #viewport: Viewport | undefined;
    /** Detach the popover from its anchor. */
    #detach: () => void;
    /** The popover element and the anchor it is attached to. */
    #attached: { readonly content: HTMLElement; readonly anchor: HTMLElement } | undefined;

    /** Create the state of a popover, open when its options ask for it. */
    constructor(options: PopoverOptions = {}) {
        // follow the controlled state, else the popover's own
        this.#dismissal = new Dismissal();
        this.id = createUniqueId();
        this.state = new OpenState(options, this.id);
        this.isOpen = this.state.isOpen;
        this.isModal = () => options.modal === true;
        this.isTitled = () => this.#titles.size() > 0;
        this.isDescribed = () => this.#descriptions.size() > 0;
        this.#titles = new CollectionBuilder();
        this.#descriptions = new CollectionBuilder();
        this.#anchor = undefined;
        this.#content = undefined;
        this.#focused = undefined;
        this.#isShown = false;
        this.#unplace = () => undefined;
        this.#unplaceModal = () => undefined;
        this.#viewport = undefined;
        this.#detach = () => undefined;
        this.#attached = undefined;

        // stop placing the popover and drop its anchor once its owner goes away
        onCleanup(() => {
            this.#dismissal.stop();
            this.#unplace();
            this.#release();
        });
    }

    /** Read the popover element, undefined until it mounts. */
    protected get content(): HTMLElement | undefined {
        return this.#content;
    }

    /** Set the button of the popover's root. */
    setTrigger(element: HTMLElement): void {
        this.state.setTrigger(element);
    }

    /** Close the popover as the trigger it is open from goes away. */
    drop(element: HTMLElement | undefined): void {
        if (element !== undefined && untrack(() => this.isOpen() && this.state.isFrom(element))) {
            this.close(new OpenChange("none", undefined, undefined, false));
        }
    }

    /** Read the element the popover is placed beside. */
    #beside(): HTMLElement | undefined {
        return this.#anchor ?? untrack(this.state.trigger)?.element;
    }

    /** Set the element the popover is placed beside in place of its trigger. */
    setAnchor(element: HTMLElement | undefined): void {
        // take it, and place a shown popover there
        this.#anchor = element;
        const content = this.#content;
        const anchor = this.#beside();
        if (this.#isShown && content !== undefined && anchor !== undefined) {
            this.#replace(content, anchor);
        }
    }

    /** Label the popover by its title until the title unmounts. */
    title(): void {
        this.#titles.add(`${this.id}-title`);
    }

    /** Describe the popover by its description until the description unmounts. */
    describe(): void {
        this.#descriptions.add(`${this.id}-description`);
    }

    /** Set the element whose content slides as the popover moves to another trigger. */
    setViewport(element: HTMLElement): void {
        this.#viewport = new Viewport(element);
    }

    /** Set the popover element. */
    setContent(element: HTMLElement): void {
        this.#content = element;
    }

    /** Attach a popover that shows to its anchor before its first frame, while it shows. */
    #attach(): void {
        // leave one beside its anchor already
        const content = this.#content;
        const anchor = this.#beside();
        if (this.#attached?.content === content && this.#attached?.anchor === anchor) {
            return;
        }

        // leave the old anchor, anchoring a modal popover by its dialog instead
        this.#release();
        const isAnchored =
            content !== undefined &&
            anchor !== undefined &&
            !(content instanceof HTMLDialogElement);
        this.#detach = isAnchored ? Position.attach(content, anchor, this.id) : () => undefined;
        this.#attached = isAnchored ? { content, anchor } : undefined;
    }

    /** Detach the popover from its anchor as it hides or goes away. */
    #release(): void {
        this.#detach();
        this.#detach = () => undefined;
        this.#attached = undefined;
    }

    /** Open the popover, unless its handler cancels it. */
    open(change: OpenChange<Payload> = new OpenChange()): void {
        // move an open popover to another trigger, from where it is
        const content = this.#content;
        const isElsewhere = this.state.isElsewhere(change);
        if (this.isOpen() && isElsewhere && content !== undefined && this.#isShown) {
            const from = content.getBoundingClientRect();
            const beside = this.#beside()?.getBoundingClientRect();
            this.#viewport?.keep();
            this.state.set(true, change);
            flush();
            if (!change.isCanceled) {
                this.#move(content, from, beside);
            }
        }
        // open a closed one
        else if (!this.isOpen()) {
            this.state.set(true, change);
        }
    }

    /** Toggle the popover from a trigger, or move it there from another. */
    toggle(event: Event, trigger: OpenTrigger<Payload>): void {
        // leave the platform's own toggle, as the state shows and hides the popover
        event.preventDefault();
        const change = new OpenChange("trigger-press", event, trigger);
        if (untrack(() => this.state.isFrom(trigger.element))) {
            this.close(change);
        } else {
            this.open(change);
        }
    }

    /** Place a shown popover beside its trigger of now, gliding there from where it was. */
    #move(content: HTMLElement, from: DOMRect, beside: DOMRect | undefined): void {
        // leave one its owner placed elsewhere
        const anchor = this.#beside();
        if (anchor === undefined) {
            return;
        }

        // anchor it to the trigger of now
        this.#replace(content, anchor);

        // glide there, its content sliding the same way
        Position.animate(content, from);
        if (beside !== undefined) {
            this.#viewport?.slide(beside, anchor.getBoundingClientRect());
        }
        this.enter(content);
    }

    /** Place a shown popover beside another anchor. */
    #replace(content: HTMLElement, anchor: HTMLElement): void {
        // anchor a modal popover by its dialog, else by the platform
        if (content instanceof HTMLDialogElement) {
            this.#unplaceModal();
            this.#unplaceModal = Position.anchor(content, anchor);
        } else {
            this.#unplace();
            this.#attach();
            this.#unplace = Position.place(content, anchor);
        }
    }

    /** Close the popover, unless its handler cancels it. */
    close(change: OpenChange<Payload> = new OpenChange()): void {
        if (this.isOpen()) {
            this.state.set(false, change);
        }
    }

    /** Refuse the platform opening the popover where its owner does. */
    request(event: ToggleEvent): void {
        // remember where the focus was before the platform hides it
        const focused = document.activeElement;
        const isInside = event.newState === "closed" && this.#content?.contains(focused) === true;
        this.#focused = isInside && focused instanceof HTMLElement ? focused : undefined;

        // leave a popover that opens by its state
        if (event.newState !== "open" || this.isOpen()) {
            return;
        }

        // open by the platform, which the state follows, anchored before its first frame
        this.#isShown = true;
        const trigger = untrack(this.state.trigger);
        if (this.state.follow(true, new OpenChange("trigger-press", event, trigger))) {
            this.#attach();
        }
        // refuse it where the state refuses
        else {
            this.#isShown = false;
            event.preventDefault();
        }
    }

    /** Follow the platform opening or closing the popover, such as on Escape or a click outside. */
    follow(event: ToggleEvent): void {
        // place a shown popover by script where the browser lacks anchor positioning, now it has a size
        this.#isShown = event.newState === "open";
        if (this.#isShown) {
            const content = this.#content;
            const anchor = this.#beside();
            this.#unplace =
                content === undefined || anchor === undefined
                    ? () => undefined
                    : Position.place(content, anchor);
            this.open();
            if (content !== undefined) {
                this.#dismissal.start(content);
                this.enter(content);
            }
        }
        // detach it, then close it, or show it again where its owner refuses
        else {
            this.#unplace();
            this.#release();
            if (this.#dismiss()) {
                this.#focused = undefined;
                this.exit();
            } else {
                this.sync(true);
            }
        }
    }

    /** Hand the focus back to the trigger, unless it moved on elsewhere or never moved in. */
    protected exit(): void {
        // leave the focus of a popover that never takes it
        if (this.#content?.popover !== "auto") {
            return;
        }

        // hand it back from inside or from nowhere
        const focused = document.activeElement;
        if (focused === document.body || this.#content?.contains(focused)) {
            untrack(this.state.trigger)?.element.focus({ preventScroll: true });
        }
    }

    /** Move the focus into the shown popover, where it was or to its first control. */
    protected enter(content: HTMLElement): void {
        // leave the focus where it is for a popover that never takes it
        if (content.popover !== "auto") {
            return;
        }

        // leave a focus already inside, else focus the first shown autofocused control or the first one
        if (!content.contains(document.activeElement)) {
            const tabbables = tabbablesIn(content);
            const autofocused = tabbables.find((element) => element.autofocus);
            const target = this.#focused ?? autofocused ?? tabbables[0] ?? content;
            target.focus({ preventScroll: true });
        }
        this.#focused = undefined;
    }

    /** Follow the platform closing the popover, reporting whether its owner took it. */
    #dismiss(): boolean {
        // read why, unless the state closed it
        const content = this.#content;
        const trigger = untrack(this.state.trigger)?.element;
        const change =
            content === undefined
                ? new OpenChange<never>()
                : this.#dismissal.change(content, trigger);
        this.#dismissal.stop();

        return !untrack(this.isOpen) || this.state.follow(false, change);
    }

    /** Close a modal popover as the platform asks for, such as on Escape or a press outside. */
    requestModal(event: Event & { readonly currentTarget: HTMLDialogElement }): void {
        const change = this.#dismissal.request(event);
        if (change !== undefined) {
            this.close(change);
        }
    }

    /** Follow the platform closing a modal popover, showing it again where its owner refuses. */
    followModal(): void {
        // leave one its state closed
        if (!this.#isShown) {
            this.#dismissal.stop();

            return;
        }

        // close it, or show it again
        this.#isShown = false;
        this.#unplace();
        if (!this.#dismiss()) {
            this.sync(true);
        }
    }

    /** Mark the content as it shows or hides, where the keyboard asked for it. */
    mark(content: HTMLElement): void {
        this.state.mark(content);
    }

    /** Show the popover element anchored to its trigger, or hide it. */
    sync(isOpen: boolean): void {
        if (this.#content === undefined || isOpen === this.#isShown) {
            return;
        }

        // show a dialog element modally and lock the page behind it, else as a popover
        const content = this.#content;
        this.mark(content);
        if (isOpen && content instanceof HTMLDialogElement) {
            TopLayer.of(content).showModal(content);
            this.#dismissal.start(content);
            this.#unplace = this.#holdModal(content);
        }
        // show it beside its trigger
        else if (isOpen) {
            TopLayer.of(content).showPopover(
                content,
                () => {
                    const trigger = untrack(this.state.trigger)?.element;
                    this.#attach();
                    content.showPopover(trigger === undefined ? undefined : { source: trigger });
                },
                () => untrack(this.isOpen),
            );
        }
        // hide it the way it shows
        else {
            this.#unplace();
            if (content instanceof HTMLDialogElement) {
                TopLayer.of(content).close(content);
            } else {
                TopLayer.of(content).hidePopover(content);
            }
        }
        this.#isShown = isOpen;
    }

    /** Anchor a modal popover until it closes, leaving the stack and focusing the trigger then. */
    #holdModal(content: HTMLDialogElement): () => void {
        // anchor to the trigger, or to the anchor set in its place
        const anchor = this.#beside();
        this.#unplaceModal =
            anchor === undefined ? () => undefined : Position.anchor(content, anchor);

        return () => {
            // release the anchor and the layer, and hand the focus back to the trigger
            this.#unplaceModal();
            TopLayer.of(content).close(content);
            untrack(this.state.trigger)?.element.focus();
        };
    }
}

/** A popover that opens while its trigger is hovered or focused. */
export class HoverPopover<Payload = unknown> extends PopoverState<Payload> {
    /** The wait before a hovered trigger opens the popover, in milliseconds. */
    readonly delay: Accessor<number>;
    /** The wait before a trigger the pointer left closes the popover, in milliseconds. */
    readonly closeDelay: Accessor<number>;
    /** The pending open or close. */
    readonly #timer: Timeout;
    /** The way of a pointer from the trigger to the popover. */
    readonly #polygon: SafePolygon;

    /** Create a popover that waits the given delays and cancels them when its owner disposes. */
    constructor(options: OpenProperties, delay: Accessor<number>, closeDelay: Accessor<number>) {
        // set the delays, cancelling a pending change on disposal
        super(options);
        this.delay = delay;
        this.closeDelay = closeDelay;
        this.#timer = new Timeout();
        this.#polygon = new SafePolygon();
    }

    /** Close the popover as the pointer leaves its trigger, unless it heads for the popover. */
    leave(event: HoverEvent): void {
        // head for the open popover, else close at once
        const { content } = this;
        if (this.isOpen() && content !== undefined) {
            this.#polygon.enter(event, content);
        } else {
            this.#polygon.stop();
        }
        this.#polygon.defer(
            () => true,
            () => this.closeLater(new OpenChange("trigger-hover")),
        );
    }

    /** Leave the focus on the trigger a pointer or the focus rests on. */
    protected override enter(): void {}

    /** Leave the focus where it is. */
    protected override exit(): void {}

    /** Open the popover after the open delay, at once where it moves from another trigger. */
    openLater(change?: OpenChange<Payload>): void {
        this.#polygon.stop();
        if (untrack(this.isOpen)) {
            this.open(change);
        } else {
            this.#timer.set(() => this.open(change), this.delay());
        }
    }

    /** Close the popover after the close delay. */
    closeLater(change?: OpenChange<Payload>): void {
        this.#timer.set(() => this.close(change), this.closeDelay());
    }

    /** Open the popover now, cancelling a pending change. */
    override open(change?: OpenChange<Payload>): void {
        this.#polygon.stop();
        this.#timer.clear();
        super.open(change);
    }

    /** Close the popover now, cancelling a pending change. */
    override close(change?: OpenChange<Payload>): void {
        this.#polygon.stop();
        this.#timer.clear();
        super.close(change);
    }
}

/** How a popover opens. */
export interface PopoverOptions extends OpenProperties {
    /** Whether the open popover traps the focus and makes the page behind it inert. */
    readonly modal?: boolean;
}

/** The properties of a popover root. */
export interface PopoverProperties<Payload = unknown> extends PopoverOptions {
    /** The popover that triggers elsewhere open, which holds the open state in the root's place. */
    readonly state?: PopoverState<Payload>;
    /** The trigger and content, or what it shows for the trigger it opened from. */
    readonly children?: OpenChildren<Payload>;
}

/** The properties of a popover's trigger, a native button's attributes included. */
export type PopoverTriggerProperties<Payload = unknown> = ElementProperties &
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "style"> &
    TriggerProperties<Payload, PopoverState<Payload>>;

/** The properties of a popover's content besides its declared ones: its anchor and gap. */
export interface PopoverContentAttributes extends Omit<
    JSX.HTMLAttributes<HTMLElement>,
    "class" | "ref" | "onBeforeToggle" | "onToggle" | "title"
> {
    /** Handle a non-modal popover element opening or closing, after the popover follows it. */
    readonly onToggle?: (event: ToggleEvent & { readonly currentTarget: HTMLElement }) => void;
    /** What it is placed beside in place of its trigger: an element, or a box in the viewport. */
    readonly anchor?: Anchor | undefined;
    /** The gap from the trigger in pixels, 4 by default. */
    readonly sideOffset?: number;
    /** The StyleX styles applied after the popover's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** Read the popover of the nearest popover root, refusing elements outside one. */
export function usePopover(): PopoverState {
    const popover = useContext(PopoverContext);
    if (popover === null) {
        throw new TypeError("popover elements need a popover root around them");
    }

    return popover;
}

/** Connect a trigger to the popover content it opens. */
export function Popover<Payload = unknown>(properties: PopoverProperties<Payload>): JSX.Element {
    // take the caller's popover, else one of its own
    const popover = stateOf(properties, () => new PopoverState<Payload>(properties));

    return (
        <PopoverContext value={popover}>
            <OpenContext value={popover.isOpen}>
                {popover.state.render(properties.children)}
            </OpenContext>
        </PopoverContext>
    );
}

/** Render the element that toggles its popover and anchors it, a button by default. */
export function PopoverTrigger<Payload = unknown>(
    properties: PopoverTriggerProperties<Payload>,
): JSX.Element {
    // open its root's popover, or the one it is given from elsewhere
    const given = untrack(() => properties.state);
    const popover = given ?? usePopover();
    const id = popover.state.triggerId();
    const rest = omit(properties, "state", "payload");
    let element: HTMLElement | undefined;
    onCleanup(() => given?.drop(element));

    return renderElement("button", "popover-trigger", rest, [], {
        type: "button",
        id,
        get "data-popup-open"() {
            return popover.state.isFrom(element) ? "" : undefined;
        },
        get popovertarget() {
            return popover.isModal() ? undefined : popover.id;
        },
        "aria-haspopup": "dialog",
        get "aria-expanded"() {
            // leave a trigger alone with its popover to the platform, which tells it open
            if (given === undefined && !popover.isModal()) {
                return undefined;
            }

            return popover.state.isFrom(element) ? "true" : "false";
        },
        "aria-controls": popover.id,
        ref: (target: HTMLElement) => {
            element = target;
            if (given === undefined) {
                popover.setTrigger(target);
            }
        },
        onClick: (event: MouseEvent & { readonly currentTarget: HTMLElement }) =>
            popover.toggle(event, { element: event.currentTarget, payload: properties.payload }),
    });
}

/** Render content in the top layer beside its trigger, labelled by the trigger. */
export const PopoverContent = defineComponent({
    name: "popoverContent",
    properties: POPOVER_CONTENT_PROPERTIES,
    render(
        properties: RenderProperties<PopoverContentAttributes, typeof POPOVER_CONTENT_PROPERTIES>,
    ): JSX.Element {
        // read the popover and its placement
        const popover = usePopover();
        const { scheduler } = useEnvironment();
        const rest = omit(
            properties,
            "anchor",
            "side",
            "align",
            "sideOffset",
            "onToggle",
            "width",
            "popover",
            "children",
        );

        // mount the parts while on the page, and in server markup, which opens without scripts
        const [isServed, setServed] = createSignal(isServer || isHydrating(), { ownedWrite: true });
        onSettled(() => {
            setServed(false);
        });
        const children = (): JSX.Element => (
            <Show when={isServed() || popover.state.isPresent()}>
                <Boundary ungranted="show" fallback={OverlayFailure}>
                    {properties.children}
                </Boundary>
            </Show>
        );
        const modalRest = omit(rest, "tabindex");
        const label = (): string | undefined =>
            properties["aria-label"] === undefined
                ? popover.isTitled()
                    ? `${popover.id}-title`
                    : popover.state.labelId()
                : undefined;

        // show and hide the popover as it opens and closes
        createEffect(popover.isOpen, (isOpen) => untrack(() => popover.sync(isOpen)));

        return (
            <Overlay>
                <PositionAnchor
                    anchor={properties.anchor}
                    onAnchor={(element) => popover.setAnchor(element)}
                />
                <Show
                    when={popover.isModal()}
                    fallback={renderElement(
                        "div",
                        "popover-content",
                        rest,
                        () => [
                            text.sm,
                            surface.overlay,
                            styles.content,
                            properties.width === "fit" && styles.fit,
                            Position.beside(properties.side, properties.align),
                            Position.offset(properties.side, properties.sideOffset),
                        ],
                        {
                            id: popover.id,
                            get popover() {
                                return properties.popover;
                            },
                            role: "dialog" as const,
                            tabindex: -1,
                            get "aria-labelledby"() {
                                return label();
                            },
                            get "aria-describedby"() {
                                return popover.isDescribed()
                                    ? `${popover.id}-description`
                                    : undefined;
                            },
                            get "data-open"() {
                                return popover.isOpen() ? "" : undefined;
                            },
                            get "data-closed"() {
                                return popover.isOpen() ? undefined : "";
                            },
                            get "data-side"() {
                                return properties.side;
                            },
                            get "data-align"() {
                                return properties.align;
                            },
                            ref: (element) => {
                                TopLayer.of(element).watch(element, scheduler);
                                popover.setContent(element);
                            },
                            onBeforeToggle: (event) => popover.request(event),
                            onToggle: (event) => {
                                // follow the platform before the caller's handler, then leave the page once hidden
                                popover.follow(event);
                                properties.onToggle?.(event);
                                if (event.newState === "closed") {
                                    popover.state.unmount(event.currentTarget);
                                }
                            },
                            get children() {
                                return children();
                            },
                        },
                    )}
                >
                    <dialog
                        id={popover.id}
                        closedby="any"
                        aria-labelledby={label()}
                        aria-describedby={
                            popover.isDescribed() ? `${popover.id}-description` : undefined
                        }
                        data-slot="popover-content"
                        data-open={popover.isOpen() ? "" : undefined}
                        data-closed={popover.isOpen() ? undefined : ""}
                        data-side={properties.side}
                        data-align={properties.align}
                        {...modalRest}
                        ref={(element) => popover.setContent(element)}
                        children={children()}
                        onCancel={(event) => popover.requestModal(event)}
                        onClose={(event) => {
                            // follow the platform, then leave the page once closed
                            popover.followModal();
                            popover.state.unmount(event.currentTarget);
                        }}
                        {...style.attributes(
                            [
                                text.sm,
                                surface.overlay,
                                styles.content,
                                properties.width === "fit" && styles.fit,
                                transition.modalPopover,
                                styles.modal,
                                Position.area(properties.side, properties.align),
                                properties.xstyle,
                            ],
                            properties.style,
                        )}
                    />
                </Show>
            </Overlay>
        );
    },
});

/** The properties of a popover's content, the native element's attributes included. */
export type PopoverContentProperties = ComponentProperties<typeof PopoverContent>;

/** The properties of an element of a popover, the native element's attributes included. */
export type PopoverElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** Render an element the popover is placed beside in place of its trigger. */
export function PopoverAnchor(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    const popover = usePopover();

    return renderElement("div", "popover-anchor", properties, null, {
        ref: (element) => popover.setAnchor(element),
    });
}

/** Render content that slides as its popover moves from one trigger to another. */
export function PopoverViewport(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    const popover = usePopover();

    return renderElement("div", "popover-viewport", omit(properties, "children"), styles.viewport, {
        ref: (element) => popover.setViewport(element),
        get children() {
            return <div data-slot="popover-viewport-content">{properties.children}</div>;
        },
    });
}

/** Render the element that closes its popover, a button by default. */
export function PopoverClose(properties: PopoverTriggerProperties): JSX.Element {
    // draw a quiet close icon where the caller gives no content
    const popover = usePopover();
    const locale = useLocale();
    const isOwn = !("children" in properties) && properties.render === undefined;

    return renderElement("button", "popover-close", properties, isOwn ? styles.close : [], {
        type: "button",
        get "aria-label"() {
            return isOwn ? locale().render(t.context("action")`Close`) : undefined;
        },
        onClick: (event: MouseEvent) => popover.close(new OpenChange("close-press", event)),
        get children() {
            return contentOr(properties, () => <Icon icon="x" />);
        },
    });
}

/** Render the top of a popover with its title and description. */
export function PopoverHeader(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "popover-header", properties, styles.header);
}

/** Render the bottom row of a popover with its actions. */
export function PopoverFooter(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "popover-footer", properties, styles.footer);
}

/** Render the title that labels its popover. */
export function PopoverTitle(
    properties: PopoverElementProperties<HTMLHeadingElement>,
): JSX.Element {
    // label the popover for as long as the title renders
    const popover = usePopover();
    popover.title();

    return renderElement("h2", "popover-title", properties, [text.sm, styles.title], {
        get id() {
            return `${popover.id}-title`;
        },
    });
}

/** Render the description that describes its popover. */
export function PopoverDescription(
    properties: PopoverElementProperties<HTMLParagraphElement>,
): JSX.Element {
    // describe the popover for as long as the description renders
    const popover = usePopover();
    popover.describe();

    return renderElement("p", "popover-description", properties, [text.sm, styles.description], {
        get id() {
            return `${popover.id}-description`;
        },
    });
}
