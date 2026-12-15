import { isServer } from "@solidjs/web";
import { type Accessor, createEffect, onSettled } from "solid-js";
import { createEventListener, makeEventListener } from "./event-listener.ts";
import { access, createHydratableSignal, type FalsyValue, type MaybeAccessor } from "./utils.ts";
import { useEnvironment } from "../page/context.ts";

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

/** Focus the element the ref receives once settled, when it has the `autofocus` attribute. */
export function autofocus(): (element: HTMLElement) => void {
    // focus it as the platform does only on load or opening, without scrolling the page,
    //  unless another element holds the focus, which HTML's autofocus leaves too
    let target: HTMLElement | undefined;
    onSettled(() => {
        const active = document.activeElement;
        const isFree = active === null || active === document.body;
        if (isFree && target?.hasAttribute("autofocus") === true) {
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
