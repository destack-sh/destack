import { expect, test, vi } from "@destack/test";
import { render } from "../test/dom.ts";
import { renderOnServer } from "../test/hydration.ts";
import { Hosted } from "./shell.fixture.tsx";

/** The server's HTML of the framed page. */
const { Hosted: html = "" } = await renderOnServer("src/frame/shell.fixture.tsx");

test("hydrate a framed page on the panel its server rendered", () => {
    // frame the page, collecting the warnings hydration gives and the connects it sends its shell
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const connects: string[] = [];
    vi.spyOn(window, "postMessage").mockImplementation((_message: unknown, origin: unknown) => {
        connects.push(String(origin));
    });

    // hydrate the server's page
    const container = document.createElement("div");
    container.innerHTML = html;
    render(() => <Hosted />, { container, hydrate: true });
    const warnings = [...warn.mock.calls];
    warn.mockRestore();

    // render the host's panel on both sides, connecting to the shell in the browser alone
    expect([html, container.textContent, warnings, connects]).toEqual([
        "<p _hk=00000000100>opened on <!--$-->navigation<!--/--></p>",
        "opened on navigation",
        [],
        ["https://home.example.test"],
    ]);
});
