import { SOURCE_LOCALIZATION } from "@destack/locale";
import { yieldToEventLoop } from "@destack/environment";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { ViewPage } from "../static/page.ts";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { DIGEST, mount, view } from "./description.fixture.tsx";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The milliseconds the browser takes at most to describe its machine once hydrated. */
const DESCRIBE_TIME = 1000;

/** The page its server served, compiled once before the test. */
const html = await serveOnServer("src/scope/description.fixture.tsx");

test("describe the machine in the browser alone", async () => {
    // load the page as the document
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => {
        reported.mockRestore();
        logged.mockRestore();
    });
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));
    const served = document.body.querySelector("p")?.textContent;

    // hydrate the whole page and wait for its description
    const uninstall = installHydration(document.documentElement);
    const page = await ViewPage.open(view, { actions: [], icons: [] });
    const closing = new AbortController();
    const dispose = hydrate(
        () =>
            page.render(
                mount(closing.signal),
                page.root(testBrowser(), new IconSpriteDocument(document), SOURCE_LOCALIZATION),
            ),
        document,
    );
    await changed(
        document.body,
        () => document.body.querySelector("p")?.textContent === DIGEST,
        DESCRIBE_TIME,
    );
    const hydrated = document.body.querySelector("p")?.textContent;

    // end the page
    closing.abort(new DOMException("the page ended", "AbortError"));
    dispose();
    uninstall();
    await yieldToEventLoop();

    // serve the wait, then show the browser's description, with nothing reported
    expect([served, hydrated, reported.mock.calls, logged.mock.calls]).toEqual([
        "describing",
        DIGEST,
        [],
        [],
    ]);
});
