import { expect, onTestFinished, test, vi } from "@destack/test";
import { present } from "@destack/schema";
import { flush } from "@destack/view";
import { render, renderOnServer, stubPopovers } from "@destack/view/test";
import { createComponent } from "solid-js";
import type { OpenChange } from "../layer/index.ts";
import { Shared } from "./popover.fixture.tsx";

/** The server's HTML of the popover. */
const { Shared: html = "" } = await renderOnServer("src/popover/popover.fixture.tsx");

/** Open the served popover by the platform, then hydrate it. */
function hydrateOpen(onOpenChange?: (open: boolean, change: OpenChange) => void) {
    // press its trigger before any script runs, and focus its control
    stubPopovers();
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    onTestFinished(() => container.remove());
    const trigger = present(container.querySelector<HTMLElement>("[popovertarget]"), "trigger");
    const content = present(container.querySelector<HTMLElement>("[popover]"), "content");
    const control = present(content.querySelector("button"), "control");
    trigger.click();
    control.focus();

    // hydrate it, collecting the warnings
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(() => createComponent(Shared, { onOpenChange }), { container, hydrate: true });
    flush();
    const warnings = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();

    return {
        trigger,
        warnings,
        read: () => ({
            isShown: content.matches(":popover-open"),
            isOpen: content.dataset["open"] !== undefined,
            isSame: content.querySelector("button") === control,
            isFocused: document.activeElement === control,
        }),
    };
}

test("take over an open popover", () => {
    // hydrate it, then press its trigger again
    const { trigger, read, warnings } = hydrateOpen();
    const hydrated = read();
    trigger.click();
    flush();

    expect({ warnings, hydrated, isShown: read().isShown }).toEqual({
        warnings: [],
        hydrated: { isShown: true, isOpen: true, isSame: true, isFocused: true },
        isShown: false,
    });
});

test("hide an open popover its owner refuses", () => {
    const changes: [boolean, string][] = [];
    const { read } = hydrateOpen((open, change) => {
        changes.push([open, change.reason]);
        change.cancel();
    });
    const { isShown, isOpen } = read();

    expect({ changes, isShown, isOpen }).toEqual({
        changes: [[true, "trigger-press"]],
        isShown: false,
        isOpen: false,
    });
});
