import type { Clock } from "@destack/environment";
import { present } from "@destack/schema";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    flush,
    type JSX,
    LOADING_DELAY,
    untrack,
} from "@destack/view";
import { CollectionBuilder } from "../collection/collection.ts";
import { TopLayer } from "./layer.ts";

/** Why an overlay opens or closes. */
export type OpenReason =
    | "trigger-press"
    | "trigger-hover"
    | "trigger-focus"
    | "close-press"
    | "item-press"
    | "escape-key"
    | "outside-press"
    | "focus-out"
    | "input"
    | "swipe"
    | "none";

/** The reasons only the keyboard has. */
const KEYBOARD: ReadonlySet<OpenReason> = new Set<OpenReason>([
    "escape-key",
    "input",
    "trigger-focus",
]);

/** Whether the overlay around is open, always outside one. */
export const OpenContext = createContext<Accessor<boolean>>(() => true);

/** An element that opens an overlay, with what the overlay shows for it. */
export interface OpenTrigger<Payload = unknown> {
    /** The element, which the overlay is placed beside and hands the focus back to. */
    readonly element: HTMLElement;
    /** What the overlay shows, undefined for a trigger without any. */
    readonly payload: Payload | undefined;
}

/** A change of an overlay's open state, which its handler may cancel. */
export class OpenChange<Payload = unknown> {
    /** Why the overlay opens or closes, none where code asks for it. */
    readonly reason: OpenReason;
    /** The event that asks for it, undefined where code does. */
    readonly event: Event | undefined;
    /** The trigger that asks for it, undefined where none does. */
    readonly trigger: OpenTrigger<Payload> | undefined;
    /** Whether a handler may cancel it, as it may not where another popup takes its place. */
    readonly isCancelable: boolean;
    /** Whether a handler canceled it. */
    #isCanceled: boolean;

    /** Create a change a handler has not canceled. */
    constructor(
        reason: OpenReason = "none",
        event?: Event,
        trigger?: OpenTrigger<Payload>,
        isCancelable = true,
    ) {
        // start without a handler's word
        this.reason = reason;
        this.event = event;
        this.trigger = trigger;
        this.isCancelable = isCancelable;
        this.#isCanceled = false;
    }

    /** Whether a handler canceled it. */
    get isCanceled(): boolean {
        return this.#isCanceled;
    }

    /** Whether the keyboard asks for it: by a key, by typing, by the focus or by a press. */
    get isByKeyboard(): boolean {
        const { event, reason } = this;
        const isPress = event instanceof MouseEvent && event.type === "click" && event.detail === 0;

        return KEYBOARD.has(reason) || event instanceof KeyboardEvent || isPress;
    }

    /** Leave the overlay as it is, where it may be. */
    cancel(): void {
        this.#isCanceled = this.isCancelable;
    }
}

/** The open state a root takes: controlled through `open`, else its own. */
export interface OpenProperties {
    /** Whether it is open, which makes the open state controlled. */
    readonly open?: boolean | undefined;
    /** Whether it starts open when its state is uncontrolled. */
    readonly defaultOpen?: boolean | undefined;
    /** Handle it opening or closing, which `change.cancel()` refuses. */
    readonly onOpenChange?: ((open: boolean, change: OpenChange) => void) | undefined;
}

/** What a trigger opens, and what that shows for it. */
export interface TriggerProperties<Payload, State> {
    /** What it opens, its root's by default. */
    readonly state?: State;
    /** What that shows for this trigger. */
    readonly payload?: Payload;
}

/** The content of a root, or what it shows for the trigger it opened from. */
export type OpenChildren<Payload> =
    | JSX.Element
    | ((payload: Accessor<Payload | undefined>) => JSX.Element);

/** The open state of an overlay, controlled by its owner or its own, and what opened it. */
export class OpenState<Payload = unknown> {
    /** Whether the overlay is open. */
    readonly isOpen: Accessor<boolean>;
    /** Whether the overlay's content is on the page: while open, and while it leaves. */
    readonly isPresent: Accessor<boolean>;
    /** How many times it opened, counting an open start. */
    readonly #opens: Accessor<number>;
    /** Set the open whose exit motion ended, which takes its content off the page. */
    readonly #setExited: (opens: number) => void;
    /** Whether the browser opened it before the page ran, until it closes. */
    readonly isAdopted: Accessor<boolean>;
    /** Set whether the browser opened it before the page ran. */
    readonly #setAdopted: (isAdopted: boolean) => void;
    /** The trigger it last opened from, a root's own one until then. */
    readonly trigger: Accessor<OpenTrigger<Payload> | undefined>;
    /** Whether the keyboard opened or closed it last, which no motion follows. */
    #isInstant: boolean;
    /** Replace the overlay's own state. */
    readonly #setOwn: (isOpen: boolean) => void;
    /** The properties of its root. */
    readonly #properties: OpenProperties;
    /** The id of the overlay. */
    readonly #id: string;
    /** How many triggers it gave an id. */
    #count: number;
    /** Count the changes of the trigger. */
    readonly #turn: () => void;
    /** The trigger it last opened from. */
    #last: OpenTrigger<Payload> | undefined;
    /** The element of a root's own trigger. */
    #root: HTMLElement | undefined;
    /** The checks of the content's readiness the overlay waits for. */
    readonly #waits: CollectionBuilder<Accessor<boolean>>;

    /** Create the state of a root, open when its properties ask for it. */
    constructor(properties: OpenProperties, id: string) {
        // follow the owner's state, else its own
        this.#id = id;
        this.#count = 0;
        const [own, setOwn] = createSignal(
            untrack(() => properties.defaultOpen === true),
            { ownedWrite: true },
        );
        const [turns, setTurns] = createSignal(0, { ownedWrite: true });
        this.#isInstant = false;
        this.#turn = () => setTurns((count) => count + 1);
        this.#last = undefined;
        this.#root = undefined;
        this.#waits = new CollectionBuilder();
        this.trigger = () => {
            // follow the triggers it opens from
            turns();

            return (
                this.#last ??
                (this.#root === undefined ? undefined : { element: this.#root, payload: undefined })
            );
        };
        this.isOpen = () => (properties.open === undefined ? own() : properties.open);
        this.#setOwn = setOwn;
        this.#properties = properties;

        // show the content until the exit motion of the last open ends
        this.#opens = createMemo((opens: number = 0) => (this.isOpen() ? opens + 1 : opens));
        const [exited, setExited] = createSignal(0, { ownedWrite: true });
        this.isPresent = () => {
            // read the opens first, so the memo counts each one
            const opens = this.#opens();

            return this.isOpen() || exited() !== opens;
        };
        this.#setExited = setExited;

        // follow whether the browser opened it
        const [isAdopted, setAdopted] = createSignal(false, { ownedWrite: true });
        this.isAdopted = isAdopted;
        this.#setAdopted = (next) => void setAdopted(next);
    }

    /** Take the content off the page once its exit motion ends, unless it opened again. */
    unmount(content: HTMLElement): void {
        TopLayer.of(content).leave(content, () => {
            if (!untrack(this.isOpen)) {
                this.#setExited(untrack(this.#opens));
                this.#setAdopted(false);
            }
        });
    }

    /** Hide the overlay until the content is ready. */
    wait(isReady: Accessor<boolean>): void {
        this.#waits.add(isReady);
    }

    /** Follow whether the overlay shows: open, and its content ready or the loading delay over. */
    visibility(clock: Pick<Clock, "setTimeout" | "clearTimeout">): Accessor<boolean> {
        // mark each opening late at the loading delay
        const [late, setLate] = createSignal(0, { ownedWrite: true });
        createEffect(this.#opens, (opens) => {
            const timer = clock.setTimeout(() => setLate(opens), LOADING_DELAY);

            return () => clock.clearTimeout(timer);
        });

        // show it once its content is ready or the opening is late
        const isReady = () => this.#waits.items().every((each) => each());

        return () => this.isOpen() && (isReady() || late() === this.#opens());
    }

    /** What the overlay shows for the trigger it last opened from. */
    readonly payload = (): Payload | undefined => this.trigger()?.payload;

    /** Mark an overlay's element as it shows or hides, where the keyboard asked for it. */
    mark(element: HTMLElement): void {
        element.toggleAttribute("data-instant", this.#isInstant);
    }

    /** Give a trigger an id, which labels the overlay while it is open from it. */
    triggerId(): string {
        this.#count += 1;

        return this.#count === 1 ? `${this.#id}-trigger` : `${this.#id}-trigger-${this.#count}`;
    }

    /** Read the id of the trigger that labels the overlay, undefined where none has one. */
    labelId(): string | undefined {
        // take the trigger it opened from, else the root's own, else the first
        const id = this.trigger()?.element.id ?? this.#root?.id ?? "";
        const first = this.#count === 0 ? undefined : `${this.#id}-trigger`;

        return id === "" ? first : id;
    }

    /** Read the name of the trigger that labels the overlay, undefined where none has one. */
    title(): string | undefined {
        // take its label, else its words without its icons, keys and choice
        const element = this.trigger()?.element;
        const label = element?.getAttribute("aria-label") ?? undefined;
        if (element === undefined || label !== undefined) {
            return label;
        }
        const copy = element.ownerDocument.importNode(element, true);
        for (const hidden of copy.querySelectorAll("[aria-hidden=true]")) {
            hidden.remove();
        }

        return copy.textContent.trim() || undefined;
    }

    /** Render a root's content, for the trigger it opened from where it asks. */
    render(children: OpenChildren<Payload>): JSX.Element {
        return isAsking(children) ? untrack(() => children(this.payload)) : children;
    }

    /** Take the element of a root's own trigger. */
    setTrigger(element: HTMLElement): void {
        this.#root = element;
    }

    /** Report whether a change opens it from another trigger than the one before. */
    isElsewhere({ trigger }: OpenChange<Payload>): boolean {
        const element = untrack(this.trigger)?.element;

        return trigger !== undefined && trigger.element !== element;
    }

    /** Report whether it is open from an element's trigger, any one while it has none. */
    isFrom(element: HTMLElement | undefined): boolean {
        const trigger = this.trigger();

        return this.isOpen() && (trigger === undefined || trigger.element === element);
    }

    /** Open or close the overlay, unless its handler cancels the change. */
    set(isOpen: boolean, change: OpenChange<Payload>): void {
        if (this.ask(isOpen, change)) {
            this.#setOwn(isOpen);
        }
    }

    /** Open the overlay once what it shows for the change's trigger rendered. */
    show(change: OpenChange<Payload>): void {
        if (this.ask(true, change)) {
            flush();
            this.#setOwn(true);
        }
    }

    /** Ask the owner for a change, taking its trigger unless the owner cancels it. */
    ask(isOpen: boolean, change: OpenChange<Payload>): boolean {
        // show the trigger's payload until the overlay opens from another
        this.#isInstant = change.isByKeyboard;
        this.#properties.onOpenChange?.(isOpen, change);
        if (!change.isCanceled && isOpen && change.trigger !== undefined) {
            this.#last = change.trigger;
            this.#turn();
        }

        return !change.isCanceled;
    }

    /** Take over an overlay the browser opened before the page ran, unless canceled. */
    adopt(): void {
        this.#setAdopted(true);
        this.set(true, new OpenChange("trigger-press", undefined, untrack(this.trigger)));
    }

    /** Open or close the overlay as the platform does, reporting whether it stays so. */
    follow(isOpen: boolean, change: OpenChange<Payload>): boolean {
        // take the change, running what follows it
        this.set(isOpen, change);
        flush();

        // take its own state as the change left it, as a flush inside another commits nothing yet
        const isOwn = untrack(() => this.#properties.open) === undefined;

        return (
            !change.isCancelable || (isOwn ? !change.isCanceled : untrack(this.isOpen) === isOpen)
        );
    }
}

/** Take the state a root is given, else one of its own, refusing two owners of the open state. */
export function stateOf<State>(
    properties: OpenProperties & { readonly state?: State },
    create: () => State,
): State {
    // read each alone, as the children belong inside the root
    const state = untrack(() => properties.state);
    const isOwned = untrack(
        () =>
            properties.open !== undefined ||
            properties.defaultOpen !== undefined ||
            properties.onOpenChange !== undefined,
    );
    if (state !== undefined && isOwned) {
        throw new TypeError("an overlay given a state refuses open, defaultOpen and onOpenChange");
    }

    return state ?? create();
}

/** The last press or key while an overlay was open, which tells why the platform closes it. */
export class Dismissal {
    /** The press, key or move of focus, undefined until one came. */
    #last: PointerEvent | KeyboardEvent | FocusEvent | undefined;
    /** Stop listening. */
    #stop: () => void;

    /** Create a dismissal that listens to nothing yet. */
    constructor() {
        this.#last = undefined;
        this.#stop = () => undefined;
    }

    /** Listen to the document of an open overlay until it stops. */
    start(content: Element): void {
        // listen before the page, which may stop the events
        this.stop();
        const { ownerDocument } = content;
        const listen = (event: PointerEvent | KeyboardEvent) => {
            // remember it, and stop a press on the page below
            this.#last = event;
            if (event instanceof PointerEvent && isBlocking(event, content)) {
                blockClick(content);
            }
        };
        ownerDocument.addEventListener("pointerdown", listen, true);
        ownerDocument.addEventListener("keydown", listen, true);

        // wait for a new press before a press outside closes a dialog
        const isDismissible = content.getAttribute("closedby") === "any";
        const allow = () => content.setAttribute("closedby", "any");
        if (isDismissible) {
            content.setAttribute("closedby", "closerequest");
            ownerDocument.addEventListener("pointerdown", allow, { capture: true, once: true });
        }

        // close by a press outside where the platform does not
        const isClosing = isDismissible && !("closedBy" in HTMLDialogElement.prototype);
        const stopPresses = isClosing ? closeByPress(content) : () => undefined;

        // hide a hint where the platform shows it as a manual popover
        const isHint = content.getAttribute("popover") === "hint";
        const isManual = content instanceof HTMLElement && content.popover === "manual";
        const stopHint = isHint && isManual ? hideHint(content) : () => undefined;

        // close as focus leaves the document for another frame, which the platform misses
        const view = present(ownerDocument.defaultView, "the window of an open overlay");
        const leave = (event: FocusEvent) => {
            // hide it unless focus moved into a frame inside it
            const focused = ownerDocument.activeElement;
            const isAuto = content instanceof HTMLElement && content.popover === "auto";
            const isInside = focused instanceof HTMLIFrameElement && content.contains(focused);
            if (isAuto && !isInside) {
                this.#last = event;
                content.hidePopover();
            }
        };
        view.addEventListener("blur", leave);
        this.#stop = () => {
            // stop listening
            ownerDocument.removeEventListener("pointerdown", listen, true);
            ownerDocument.removeEventListener("keydown", listen, true);
            ownerDocument.removeEventListener("pointerdown", allow, true);
            view.removeEventListener("blur", leave);
            stopPresses();
            stopHint();

            // allow a press outside again
            if (isDismissible) {
                allow();
            }
        };
    }

    /** Stop listening, forgetting the press or key. */
    stop(): void {
        this.#stop();
        this.#stop = () => undefined;
        this.#last = undefined;
    }

    /** Take a dialog's request to close, undefined where the platform closes it anyway. */
    request(
        event: Event & { readonly currentTarget: HTMLDialogElement },
    ): OpenChange<never> | undefined {
        // leave a picker inside that a person cancels, and a close the platform goes on with
        if (event.target !== event.currentTarget || !event.cancelable) {
            return undefined;
        }
        event.preventDefault();

        return this.change(event.currentTarget, undefined);
    }

    /** Read why the platform closes an overlay, by the press or key before. */
    change(content: Element, trigger: Element | undefined): OpenChange<never> {
        // read the press or key once
        const event = this.#last;
        const target = event?.target instanceof Node ? event.target : null;
        this.#last = undefined;

        // leave a popover another takes the place of, which no press or key says
        if (event === undefined) {
            const isDialog = content instanceof HTMLDialogElement;

            return new OpenChange<never>("none", undefined, undefined, isDialog);
        }
        // follow focus into a frame, a key, then a press
        else if (event instanceof FocusEvent) {
            return new OpenChange<never>("focus-out", event);
        } else if (event instanceof KeyboardEvent) {
            return new OpenChange<never>(event.key === "Escape" ? "escape-key" : "none", event);
        } else if (trigger?.contains(target) === true) {
            return new OpenChange<never>("trigger-press", event);
        }

        return new OpenChange<never>(isOutside(event, content) ? "outside-press" : "none", event);
    }
}

/** Request a dialog to close by each press that starts and ends outside it, until stopped. */
function closeByPress(content: Element): () => void {
    // follow where a press starts, leaving one while another modal is on top
    const { ownerDocument } = content;
    let isStarted = false;
    const press = (event: PointerEvent) => {
        const top = TopLayer.of(content).top();
        isStarted = (top === undefined || top === content) && isOutside(event, content);
    };

    // request the close where it ends
    const release = (event: PointerEvent) => {
        const isPress = isStarted && isOutside(event, content);
        isStarted = false;
        if (isPress && content instanceof HTMLDialogElement) {
            content.requestClose();
        }
    };

    // forget a press that turns into a scroll
    const cancel = () => (isStarted = false);
    ownerDocument.addEventListener("pointerdown", press, true);
    ownerDocument.addEventListener("pointerup", release, true);
    ownerDocument.addEventListener("pointercancel", cancel, true);

    return () => {
        ownerDocument.removeEventListener("pointerdown", press, true);
        ownerDocument.removeEventListener("pointerup", release, true);
        ownerDocument.removeEventListener("pointercancel", cancel, true);
    };
}

/** Report whether a press that closes a popover leaves the page below alone. */
function isBlocking(event: PointerEvent, content: Element): content is HTMLElement {
    // leave a press inside, and overlays that leave the focus where it is
    const isAuto = content instanceof HTMLElement && content.popover === "auto";
    if (!isAuto || !isOutside(event, content)) {
        return false;
    }

    // block every press beside a sheet, and a finger's outside the other open popovers
    const isSheet = content.dataset["sheet"] !== undefined;
    const isOnPopover =
        event.target instanceof Element && event.target.closest(":popover-open") !== null;

    return isSheet || (event.pointerType === "touch" && !isOnPopover);
}

/** Stop the click of the current press once the press closed a popover. */
function blockClick(content: HTMLElement): void {
    // stop the click before the page reads it
    const ending = new AbortController();
    const options = { capture: true, signal: ending.signal };
    const { ownerDocument } = content;
    const stop = () => ending.abort();
    const click = (event: Event) => {
        stop();
        if (!content.matches(":popover-open")) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    };
    ownerDocument.addEventListener("click", click, options);

    // leave the clicks of a scroll, a later press and a key
    for (const type of ["pointercancel", "pointerdown", "keydown"]) {
        ownerDocument.addEventListener(type, stop, options);
    }
}

/** Hide a hint by Escape and by each press outside, until stopped. */
function hideHint(content: HTMLElement): () => void {
    // hide it by a press outside
    const { ownerDocument } = content;
    const press = (event: PointerEvent) => {
        if (isOutside(event, content)) {
            content.hidePopover();
        }
    };

    // hide it alone by Escape after the page read the key, as the platform does
    const view = present(ownerDocument.defaultView, "the window of an open hint");
    const escape = (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            content.hidePopover();
        }
    };
    ownerDocument.addEventListener("pointerdown", press, true);
    view.addEventListener("keydown", escape);

    return () => {
        ownerDocument.removeEventListener("pointerdown", press, true);
        view.removeEventListener("keydown", escape);
    };
}

/** Report whether a press is outside an overlay, a press on a dialog's backdrop included. */
function isOutside(event: PointerEvent, content: Element): boolean {
    // take a press on another element by its place in the page
    if (event.target !== content) {
        return !(event.target instanceof Node && content.contains(event.target));
    }
    const { left, right, top, bottom } = content.getBoundingClientRect();
    const { clientX, clientY } = event;

    return clientX < left || clientX > right || clientY < top || clientY > bottom;
}

/** Report whether children ask for a payload, unlike rendered content, which may be an accessor. */
function isAsking<Payload>(
    children: OpenChildren<Payload>,
): children is (payload: Accessor<Payload | undefined>) => JSX.Element {
    return typeof children === "function" && children.length > 0;
}
