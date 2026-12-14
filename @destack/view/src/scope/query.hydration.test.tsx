import { SOURCE_LOCALIZATION } from "@destack/locale";
import { yieldToEventLoop } from "@destack/environment";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { ViewPage } from "../static/page.ts";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { follows, mount, view } from "./query.fixture.tsx";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The milliseconds the browser takes at most to follow the notes once hydrated. */
const FOLLOW_TIME = 1000;

/** The page its server read the notes for, compiled once before the test. */
const html = await serveOnServer("src/scope/query.fixture.tsx");

test("follow a served query once", async () => {
    // load the page as the document
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));
    const served = document.body.querySelector("p")?.textContent;

    // hydrate the whole page and wait for its follow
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
    await changed(document.body, () => follows.opened > 0, FOLLOW_TIME);
    await yieldToEventLoop();
    const hydrated = document.body.querySelector("p")?.textContent;
    const marks = [...document.body.querySelectorAll("output")].map((mark) => mark.textContent);

    // end the page, which stops the follow
    closing.abort(new DOMException("the page ended", "AbortError"));
    dispose();
    uninstall();
    await yieldToEventLoop();

    // expect the titles, one complete mark, and one closed follow
    expect([served, hydrated, marks, follows, warn.mock.calls]).toEqual([
        "bread, milk",
        "bread, milk",
        ["complete"],
        { opened: 1, closed: 1 },
        [],
    ]);
});
