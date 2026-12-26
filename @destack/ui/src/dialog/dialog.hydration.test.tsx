import { expect, onTestFinished, test, vi } from "@destack/test";
import { present } from "@destack/schema";
import { flush } from "@destack/view";
import { render, renderOnServer } from "@destack/view/test";
import { createComponent } from "solid-js";
import { type OpenChange, TopLayer } from "../layer/index.ts";
import { Commanded } from "./dialog.fixture.tsx";

/** The server's HTML of the dialog. */
const { Commanded: html = "" } = await renderOnServer("src/dialog/dialog.fixture.tsx");

/** Open the served dialog by the platform, then hydrate it. */
function hydrateOpen(onOpenChange?: (open: boolean, change: OpenChange) => void) {
    // show it as its trigger's command does, and focus its control
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    onTestFinished(() => container.remove());
    const trigger = present(container.querySelector("button"), "trigger");
    const dialog = present(container.querySelector("dialog"), "dialog");
    const control = present(dialog.querySelector("button"), "control");
    const commands = [trigger, control].map((button) => [
        button.getAttribute("command"),
        button.getAttribute("commandfor") === dialog.id,
    ]);
    dialog.showModal();
    control.focus();

    // hydrate it, collecting the warnings
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(() => createComponent(Commanded, { onOpenChange }), { container, hydrate: true });
    flush();
    const warnings = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();

    return {
        commands,
        control,
        warnings,
        read: () => ({
            isShown: dialog.open,
            isOpen: dialog.dataset["open"] !== undefined,
            isTop: TopLayer.of(dialog).top() === dialog,
            isSame: dialog.querySelector("button") === control,
            isFocused: document.activeElement === control,
        }),
    };
}

test("take over an open dialog", () => {
    // hydrate it, then press its close button
    const { commands, control, read, warnings } = hydrateOpen();
    const hydrated = read();
    control.click();
    flush();
    const { isShown, isTop } = read();

    expect({ commands, warnings, hydrated, closed: { isShown, isTop } }).toEqual({
        commands: [
            ["show-modal", true],
            ["close", true],
        ],
        warnings: [],
        hydrated: { isShown: true, isOpen: true, isTop: true, isSame: true, isFocused: true },
        closed: { isShown: false, isTop: false },
    });
});

test("close an open dialog its owner refuses", () => {
    const changes: [boolean, string][] = [];
    const { read } = hydrateOpen((open, change) => {
        changes.push([open, change.reason]);
        change.cancel();
    });
    const { isShown, isOpen, isTop } = read();

    expect({ changes, isShown, isOpen, isTop }).toEqual({
        changes: [[true, "trigger-press"]],
        isShown: false,
        isOpen: false,
        isTop: false,
    });
});
