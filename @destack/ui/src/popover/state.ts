import { isTouchSearch } from "@destack/view/primitives/focus";
import { type Accessor, createUniqueId, flush, onCleanup, untrack } from "@destack/view";
import { tabbablesIn } from "../focus/index.ts";
import {
    Dismissal,
    OpenChange,
    type OpenProperties,
    OpenState,
    type OpenTrigger,
    TopLayer,
} from "../layer/index.ts";
import { Timeout } from "@destack/view/primitives/timer";
import { type HoverEvent, SafePolygon } from "../interaction/index.ts";
import { Position } from "../position/index.ts";
import { Viewport } from "./viewport.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { isSheet } from "../position/index.ts";

/** How a popover opens. */
export interface PopoverOptions extends OpenProperties {
    /** Whether the open popover traps the focus and makes the page behind it inert. */
    readonly modal?: boolean;
}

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
        // show one the platform is closing again, at another trigger
        else if (this.isOpen() && isElsewhere) {
            this.#focused = undefined;
            this.state.set(true, change);
            flush();
            if (!change.isCanceled) {
                this.sync(true);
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
        this.#isShown = this.#isShown && event.newState === "open";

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

    /** Take over a popover the browser opened before the page ran. */
    adopt(): void {
        // leave a closed one
        const content = this.#content;
        if (content?.matches(":popover-open") !== true || this.#isShown) {
            return;
        }

        // place it beside its trigger and open the state
        this.#isShown = true;
        const anchor = this.#beside();
        if (anchor !== undefined) {
            this.#replace(content, anchor);
        }
        this.#dismissal.start(content);
        this.state.adopt();
    }

    /** Follow the platform opening or closing the popover, such as on Escape or a click outside. */
    follow(event: ToggleEvent): void {
        // leave one shown again since the platform closed it
        if (event.newState === "closed" && this.#content?.matches(":popover-open") === true) {
            this.#dismissal.stop();

            return;
        }

        // place a shown popover by script where the browser lacks anchor positioning, now it has a size
        this.#isShown = event.newState === "open";
        if (this.#isShown) {
            const content = this.#content;
            const anchor = this.#beside();
            this.#unplace();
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
        // detach it once it is gone, and close it, or show it again where its owner refuses
        else {
            const content = this.#content;
            if (content !== undefined) {
                TopLayer.of(content).leave(content, () => {
                    this.#unplace();
                    this.#release();
                });
            }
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

        // focus a control unless one inside has it, and a sheet itself to keep the keyboard down
        if (!content.contains(document.activeElement)) {
            const tabbables = tabbablesIn(content);
            const autofocused = tabbables.find((element) => element.autofocus);
            const first = isSheet(content) ? content : tabbables[0];
            const control = autofocused ?? first ?? content;
            const entry = isTouchSearch(control) ? content : control;
            (this.#focused ?? entry).focus({ preventScroll: true });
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
            if (content instanceof HTMLDialogElement) {
                this.#unplace();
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
        this.#unplaceModal();
        this.#unplaceModal =
            anchor === undefined ? () => undefined : Position.anchor(content, anchor);

        return () => {
            // close it, let go of its anchor once it is gone, and focus the trigger
            const layer = TopLayer.of(content);
            layer.close(content);
            layer.leave(content, () => this.#unplaceModal());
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
