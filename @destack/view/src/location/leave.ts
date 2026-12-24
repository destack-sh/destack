import { isServer } from "@solidjs/web";
import { onCleanup } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import { type MaybeAccessor, TRANSPARENT } from "../primitives/utils.ts";

/** Ask the person to confirm before leaving the page, until the returned function is called. */
export function makePageLeave(): () => void {
    // block nothing on the server
    if (isServer) {
        return () => {};
    }
    window.addEventListener("beforeunload", block);

    return () => window.removeEventListener("beforeunload", block);
}

/** Ask the person to confirm before leaving the page while enabled, until cleanup. */
export function createPageLeaveBlocker(enabled: MaybeAccessor<boolean> = true): void {
    // block nothing on the server
    if (isServer) {
        return;
    }

    // block while a fixed flag says so, or whenever the accessor does
    if (typeof enabled === "function") {
        createEffect(
            enabled,
            (isEnabled) => (isEnabled ? makePageLeave() : undefined),
            TRANSPARENT,
        );
    } else if (enabled) {
        onCleanup(makePageLeave());
    }
}

/** Report whether a part of the page asks the person to confirm leaving it. */
export function isPageLeaveBlocked(): boolean {
    // ask the listeners as the browser does before a page leaves
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    return event.defaultPrevented;
}

/** Ask the person to confirm leaving. */
function block(event: BeforeUnloadEvent): void {
    event.preventDefault();
}
