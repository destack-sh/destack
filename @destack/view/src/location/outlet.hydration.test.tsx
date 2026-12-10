import { expect, test, vi } from "@destack/test";
import { render } from "../test/dom.ts";
import { renderOnServer } from "../test/hydration.ts";
import { Framed } from "./outlet.fixture.tsx";

/** The server's HTML of the framed page. */
const { Framed: html = "" } = await renderOnServer("src/location/outlet.fixture.tsx");

test("hydrate a framed outlet's screen on the keys its server rendered", () => {
    // frame the page, collecting the warnings hydration gives, its shell's messages dropped
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(window, "postMessage").mockImplementation(() => {});

    // hydrate the server's page
    const container = document.createElement("div");
    container.innerHTML = html;
    render(() => <Framed />, { container, hydrate: true });
    const warnings = [...warn.mock.calls];
    warn.mockRestore();

    // claim the server's screen and its sibling, following the shell in the browser alone
    expect([html, container.textContent, warnings]).toEqual([
        "<p _hk=000000010000100010>Start</p><p _hk=00000001000010006>After</p>",
        "StartAfter",
        [],
    ]);
});
