import { SOURCE_LOCALIZATION } from "@destack/locale";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { ViewPage } from "../static/page.ts";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { mount, SIGN_IN, view } from "./redirect.fixture.tsx";

/** The milliseconds the browser takes at most to load the location once hydrated. */
const LOAD_TIME = 1000;

/** The page whose server streamed its shell before the redirect, compiled once before the test. */
const html = await serveOnServer("src/location/redirect.fixture.tsx");

test("load a redirect that settled after the shell in place of the page", async () => {
    // load the page as the document
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));

    // hydrate the whole page in a tab
    const tab = testBrowser();
    const uninstall = installHydration(document.documentElement);
    const page = await ViewPage.open(view, { actions: [], icons: [] });
    const closing = new AbortController();
    const dispose = hydrate(
        () =>
            page.render(
                mount(closing.signal),
                page.root(tab, new IconSpriteDocument(document), SOURCE_LOCALIZATION),
            ),
        document,
    );
    onTestFinished(() => {
        closing.abort();
        dispose();
        uninstall();
    });
    await changed(document.body, () => tab.navigation.loads.length > 0, LOAD_TIME);

    // expect the location loaded in place of the page's entry, with no warnings
    expect([tab.navigation.loads, tab.navigation.currentEntry.index, warn.mock.calls]).toEqual([
        [SIGN_IN],
        0,
        [],
    ]);
});
