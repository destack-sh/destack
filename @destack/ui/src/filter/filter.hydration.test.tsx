import { expect, test, vi } from "@destack/test";
import { createComponent } from "solid-js";
import { render, renderOnServer, stubPopovers } from "@destack/view/test";
import { Composed } from "./filter.fixture.tsx";

/** The server's HTML of the composed filter. */
const { Composed: html = "" } = await renderOnServer("src/filter/filter.fixture.tsx");

test("hydrate a composed filter without shifting the server's hydration keys", () => {
    // show popovers in the test DOM, and collect the warnings hydration gives
    stubPopovers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // hydrate the server's filter, which keeps the server's nodes only with aligned keys
    const container = document.createElement("div");
    container.innerHTML = html;
    const served = container.querySelector("[data-slot=filter-bar]");
    render(() => createComponent(Composed, {}), { container, hydrate: true });
    const warnings = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();

    expect([
        warnings,
        served !== null && container.querySelector("[data-slot=filter-bar]") === served,
    ]).toEqual([[], true]);
});
