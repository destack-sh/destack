import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { mount, view } from "./expired.fixture.tsx";
import { ViewPage } from "./page.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The milliseconds the browser takes at most to read the rows once hydrated. */
const READ_TIME = 1000;

/** What the server reports while it serves the page past its deadline. */
const reported: unknown[] = [];
/** The spy taking the server's reports. */
const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
    reported.push(error);
});
/** The first line of each error the server logs, such as the render it contains. */
const contained: string[] = [];
/** The spy taking the server's logged errors. */
const log = vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    contained.push(String(message).split("\n")[0] ?? "");
});
/** The page served past its deadline, compiled once before the test. */
const html = await serveOnServer("src/static/expired.fixture.tsx").finally(() => {
    report.mockRestore();
    log.mockRestore();
});

test("finish an expired render in the browser", async () => {
    // load the page as the document
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));
    const served = { body: tags(document.body), text: text(document.body) };

    // hydrate the whole page and wait for its rows
    const uninstall = installHydration(document.documentElement);
    const page = await ViewPage.open(view, { actions: [], icons: [] });
    const closing = new AbortController();
    const dispose = hydrate(
        () =>
            page.render(
                mount(closing.signal),
                page.root(testBrowser(), new IconSpriteDocument(document)),
            ),
        document,
    );
    onTestFinished(() => {
        closing.abort();
        dispose();
        uninstall();
    });
    await changed(document.body, () => text(document.body) === "2 rows", READ_TIME);

    // stream the fallback in a closed document, then read the rows in the browser without misses,
    //  the sprite and the nodes after it kept, the server having contained its expired render
    const read = { body: tags(document.body), text: text(document.body) };
    expect([served, read, warn.mock.calls, reported.map(String), contained]).toEqual([
        {
            body: ["TEMPLATE", "SPAN", "svg", "SCRIPT", "TEMPLATE", "SCRIPT", "SCRIPT"],
            text: "loading",
        },
        { body: ["P", "svg", "SCRIPT", "SCRIPT", "SCRIPT"], text: "2 rows" },
        [],
        [
            "FamilyError: render of view 'rows' is unavailable: has not ended within 5000 ms",
            "FamilyError: render of view 'rows' is unavailable: its setting 'rows' is not ready after 5000 ms",
        ],
        [
            "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: FamilyError: render of view 'rows' is unavailable: its setting 'rows' is not ready after 5000 ms",
        ],
    ]);
});

/** List the tags of an element's children. */
function tags(element: HTMLElement): string[] {
    return [...element.children].map((child) => child.tagName);
}

/** Read an element's text without its scripts. */
function text(element: HTMLElement): string {
    const shown = element.cloneNode(true);
    if (!(shown instanceof HTMLElement)) {
        throw new TypeError("a cloned element is an element");
    }
    for (const script of shown.querySelectorAll("script")) {
        script.remove();
    }

    return shown.textContent;
}
