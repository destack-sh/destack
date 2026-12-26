import { expect, test, vi } from "@destack/test";
import { createComponent } from "solid-js";
import { render, renderOnServer } from "@destack/view/test";
import { Followed } from "./collection.fixture.tsx";

/** The server's HTML of the list and the element after it. */
const { Followed: html = "" } = await renderOnServer("src/collection/collection.fixture.tsx");

test("hydrate the element after a collection's items", () => {
    // collect the warnings hydration gives
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // hydrate the server's elements
    const container = document.createElement("div");
    container.innerHTML = html;
    const served = container.querySelector("output");
    render(() => createComponent(Followed, {}), { container, hydrate: true });
    const warnings = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();

    expect([warnings, served !== null && container.querySelector("output") === served]).toEqual([
        [],
        true,
    ]);
});
