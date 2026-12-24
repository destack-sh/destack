import type { Clock } from "@destack/environment";
import { present } from "@destack/schema";
import { createEffect, createUniqueId, onCleanup } from "@destack/view";
import {
    type InteractionEvent,
    interactionOf,
    isVirtualPointer,
    pointerTypeOf,
    prevent,
    REST_DISTANCE,
    stopClick,
    takePointer,
} from "./interaction.ts";

/** The milliseconds a pointer stays down before a press turns long, as iOS and Android wait. */
const LONG_PRESS_THRESHOLD = 500;

/** The milliseconds after a release in which the browser may still send its click or menu. */
const RELEASE_WINDOW = 100;

/** One step of a long press. */
export interface LongPressEvent extends InteractionEvent<
    "longpressstart" | "longpressend" | "longpress"
> {
    /** The event of the pointer going down. */
    readonly pressed: PointerEvent;
}

/** The handlers and limits of a long press. */
export interface LongPressOptions {
    /** Handle a pointer going down. */
    readonly onLongPressStart?: (event: LongPressEvent) => void;
    /** Handle the wait ending: by a long press, a release, a drift or another gesture. */
    readonly onLongPressEnd?: (event: LongPressEvent) => void;
    /** Handle a pointer down past the threshold. */
    readonly onLongPress?: (event: LongPressEvent) => void;
    /** The milliseconds a pointer stays down before the press turns long, 500 by default. */
    readonly threshold?: number;
    /** Tell assistive technology what a long press does, such as "Long press to open the menu". */
    readonly accessibilityDescription?: () => string;
    /** The only pointer that long-presses, a mouse, a pen or a finger by default. */
    readonly pointerType?: "mouse" | "pen" | "touch";
    /** Report whether a press may start here. */
    readonly canStart?: (event: PointerEvent) => boolean;
    /** Report whether the element takes no long presses. */
    readonly isDisabled?: () => boolean;
}

/** A pointer that waits for its press to turn long. */
interface LongPressRun {
    /** The element. */
    readonly element: HTMLElement;
    /** The event of the pointer going down. */
    readonly pressed: PointerEvent;
    /** The timer of the threshold. */
    readonly timer: number;
    /** The listeners that follow the pointer until the wait ends. */
    readonly listening: AbortController;
}

/**
 * A pointer resting on an element or on anything in it, after React Aria's useLongPress.
 *
 * The presses in the element stay with what is pressed until the press turns long.
 * The innermost element that long-presses takes the pointer.
 */
export class LongPress {
    /** The handlers and limits. */
    readonly #options: LongPressOptions;
    /** The clock the threshold runs on. */
    readonly #clock: Pick<Clock, "setTimeout" | "clearTimeout">;
    /** The identifier of the element that has the description. */
    readonly #descriptionId: string | undefined;
    /** The pointer that waits. */
    #run: LongPressRun | undefined = undefined;
    /** Whether the handler is running. */
    #isHandling = false;
    /** The listeners that prevent the click and the menu a long press leaves behind. */
    #leftovers = new AbortController();

    /** Create a long press with its handlers and limits. */
    constructor(options: LongPressOptions, clock: Pick<Clock, "setTimeout" | "clearTimeout">) {
        // start without a pointer
        this.#options = options;
        this.#clock = clock;

        // describe the long press in a hidden element the pressable one points to
        const description = options.accessibilityDescription;
        this.#descriptionId = description === undefined ? undefined : createUniqueId();
        if (description !== undefined && typeof document !== "undefined") {
            const element = document.createElement("div");
            element.id = this.#descriptionId ?? "";
            element.hidden = true;
            document.body.append(element);
            createEffect(description, (text) => {
                element.textContent = text;
            });
            onCleanup(() => element.remove());
        }

        // stop a pending long press once the owner goes
        onCleanup(() => {
            this.#stop();
            this.#leftovers.abort();
        });
    }

    /** Read the handlers and description a long-pressable element spreads. */
    attributes() {
        return {
            "aria-describedby": this.#descriptionId,
            onPointerDown: (event: PointerEvent) => this.#pointerDown(event),
        };
    }

    /** Wait with a pointer that goes down alone. */
    #pointerDown(pressed: PointerEvent): void {
        // leave a second pointer, other buttons and a screen reader's pointer alone
        const element = pressed.currentTarget;
        const isSecond = this.#run !== undefined;
        this.#end(pressed, true);
        this.#leftovers.abort();
        if (isSecond || !this.#accepts(pressed) || !(element instanceof HTMLElement)) {
            return;
        }
        this.#options.onLongPressStart?.(
            stepOf("longpressstart", element, pressed, pressed, false),
        );

        // turn the press long past the threshold
        const listening = new AbortController();
        const timer = this.#clock.setTimeout(
            () => this.#turn(element, pressed),
            this.#options.threshold ?? LONG_PRESS_THRESHOLD,
        );
        this.#run = { element, pressed, timer, listening };

        // stop waiting for a pointer that drifts, lets go or serves another gesture
        const view = present(element.ownerDocument.defaultView, "the pressed element's window");
        const options = { signal: listening.signal, capture: true };
        const follow = (event: PointerEvent, isCancelled: boolean): void => {
            if (event.pointerId === pressed.pointerId) {
                this.#end(event, isCancelled);
            }
        };
        const drift = (event: PointerEvent): void => {
            const { clientX, clientY } = pressed;
            if (Math.hypot(event.clientX - clientX, event.clientY - clientY) > REST_DISTANCE) {
                follow(event, true);
            }
        };
        view.addEventListener("pointermove", drift, options);
        view.addEventListener("pointerup", (event) => follow(event, false), options);

        // leave the click and the menu to a gesture that takes the pointer
        const lose = (event: PointerEvent): void => {
            if (event.pointerId === pressed.pointerId) {
                this.#end(event, true);
                this.#leftovers.abort();
            }
        };
        view.addEventListener("pointercancel", lose, options);

        // open the menu of a finger's long press nowhere but here
        this.#leftovers = new AbortController();
        if (pressed.pointerType === "touch") {
            const { signal } = this.#leftovers;
            const keep = (event: Event): void => {
                if (!this.#isHandling) {
                    prevent(event);
                }
            };
            element.addEventListener("contextmenu", keep, { signal, capture: true });
            view.addEventListener("pointerup", () => this.#release(), {
                signal,
                once: true,
                capture: true,
            });
        }
    }

    /** Turn the press long. */
    #turn(element: HTMLElement, pressed: PointerEvent): void {
        // take the pointer from the presses in the element and around it
        this.#end(pressed, false);
        takePointer(element, pressed.target instanceof Element ? pressed.target : element, pressed);

        // click nothing as the pointer lets go: a finger's touch ends where it began
        const { signal } = this.#leftovers;
        const view = present(element.ownerDocument.defaultView, "the pressed element's window");
        pressed.target?.addEventListener("touchend", prevent, { signal, once: true });
        element.addEventListener("click", stopClick, { signal, capture: true });
        view.addEventListener("pointerup", () => this.#release(), {
            signal,
            once: true,
            capture: true,
        });

        // focus the element, as a touch screen focuses only on release
        if (element.ownerDocument.activeElement !== element) {
            element.focus({ preventScroll: true, focusVisible: false });
        }

        // run the handler
        this.#isHandling = true;
        this.#options.onLongPress?.(stepOf("longpress", element, pressed, pressed, false));
        this.#isHandling = false;
    }

    /** Let the browser's click and menu through again shortly after the release. */
    #release(): void {
        const leftovers = this.#leftovers;
        this.#clock.setTimeout(() => leftovers.abort(), RELEASE_WINDOW);
    }

    /** End the wait of a pointer and report it. */
    #end(event: PointerEvent, isCancelled: boolean): void {
        const run = this.#stop();
        if (run !== undefined) {
            const { element, pressed } = run;
            const step = stepOf("longpressend", element, event, pressed, isCancelled);
            this.#options.onLongPressEnd?.(step);
        }
    }

    /** Stop the timer and the listeners of the pointer that waits. */
    #stop(): LongPressRun | undefined {
        // forget the pointer first, as a handler may press again
        const run = this.#run;
        this.#run = undefined;
        if (run !== undefined) {
            this.#clock.clearTimeout(run.timer);
            run.listening.abort();
        }

        return run;
    }

    /** Report whether a pointer long-presses here. */
    #accepts(event: PointerEvent): boolean {
        const only = this.#options.pointerType;

        return (
            event.button === 0 &&
            !isVirtualPointer(event) &&
            this.#options.isDisabled?.() !== true &&
            this.#options.canStart?.(event) !== false &&
            (only === undefined || pointerTypeOf(event) === only)
        );
    }
}

/** Read a step of a long press from the pointer event at hand. */
function stepOf(
    type: LongPressEvent["type"],
    element: HTMLElement,
    event: PointerEvent,
    pressed: PointerEvent,
    isCancelled: boolean,
): LongPressEvent {
    return { ...interactionOf(type, pointerTypeOf(event), element, event, isCancelled), pressed };
}
