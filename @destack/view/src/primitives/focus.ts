import { isServer } from "@solidjs/web";
import { type Accessor, onSettled } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import { createEventListener, makeEventListener } from "./event-listener.ts";
import { isEditableTarget } from "./keyboard.ts";
import { access, createHydratableSignal, type FalsyValue, type MaybeAccessor } from "./utils.ts";
import { useEnvironment } from "../page/context.ts";

/** The layers that move the focus into them as they open, as dialogs and popovers do. */
const LAYERS = "dialog, [popover]";

/** The fields that search a list. */
const SEARCHES = "input[type=search], input[role=combobox]";

/** The media query of a device whose main pointer is a finger. */
export const TOUCH = "(pointer: coarse)";

/** Call back as an element gains and loses the focus, until cleanup or the returned function. */
export function makeFocusListener(
    target: Element,
    callback: (isActive: boolean) => void,
    useCapture = true,
): () => void {
    // listen nowhere on the server
    if (isServer) {
        return () => {};
    }
    const stopBlur = makeEventListener(target, "blur", () => callback(false), useCapture);
    const stopFocus = makeEventListener(target, "focus", () => callback(true), useCapture);

    return () => {
        stopBlur();
        stopFocus();
    };
}

/** Follow whether an element has the focus. */
export function createFocusSignal(target: MaybeAccessor<Element>): Accessor<boolean> {
    // follow nothing on the server
    if (isServer) {
        return () => false;
    }

    // start from whether the element has the focus, then follow its focus and blur
    const [isActive, setIsActive] = createHydratableSignal(
        false,
        () => document.activeElement === access(target),
    );
    createEventListener(target, "blur", () => setIsActive(false), true);
    createEventListener(target, "focus", () => setIsActive(true), true);

    return isActive;
}

/** Report whether the focus is free for an element: in its document, off a field to type in. */
export function isFocusFree(element: HTMLElement): boolean {
    // leave the focus in another window or frame
    const document = element.ownerDocument;
    const active = document.activeElement;
    if (!document.hasFocus() || active instanceof HTMLIFrameElement) {
        return false;
    }

    return active === null || active.contains(element) || !isEditableTarget(active);
}

/** Report whether an element is a search whose focus opens a touch screen's keyboard. */
export function isTouchSearch(element: Element): boolean {
    const view = element.ownerDocument.defaultView;

    return element.matches(SEARCHES) && view?.matchMedia(TOUCH).matches === true;
}

/** Focus the element the ref receives once settled, when it has the `autofocus` attribute. */
export function autofocus(): (element: HTMLElement) => void {
    // focus it once settled while the focus is free, or as its dialog or popover opens
    let target: HTMLElement | undefined;
    onSettled(() => {
        // take a free focus, or the focus from outside a layer that just opened
        if (target?.hasAttribute("autofocus") !== true) {
            return;
        }
        const active = document.activeElement;
        const layer = target.closest(LAYERS);
        if (layer?.hasAttribute("popover") === true && isTouchSearch(target)) {
            return;
        }
        const isOpening = layer !== null && (active === null || !layer.contains(active));
        if (isFocusFree(target) || isOpening) {
            target.focus({ preventScroll: true });
        }
    });

    return (element) => {
        target = element;
    };
}

/** Focus each element an accessor gives once rendered. */
export function createAutofocus(target: Accessor<HTMLElement | FalsyValue>): void {
    // focus each element after the task that renders it
    const { clock } = useEnvironment();
    createEffect(target, (element) => {
        if (!(element instanceof HTMLElement)) {
            return undefined;
        }
        const handle = clock.setTimeout(() => element.focus());

        return () => clock.clearTimeout(handle);
    });
}
