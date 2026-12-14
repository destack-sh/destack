import { SOURCE_LOCALIZATION } from "@destack/locale";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { ViewPage } from "../static/page.ts";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { mount, view } from "./refused.fixture.tsx";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The milliseconds the browser has to show the refusal. */
const SHOW_TIME = 1000;

/** The first line of each error the server logs. */
const contained: string[] = [];
/** The spy on the server's logged errors. */
const log = vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    contained.push(String(message).split("\n")[0] ?? "");
});
/** The page with the refused notes. */
const html = await serveOnServer("src/scope/refused.fixture.tsx").finally(() => log.mockRestore());

test("hydrate a refused query's error in place", async () => {
    // load the page as the document
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));
    const served = document.body.querySelector("[role=alert]")?.outerHTML;

    // hydrate the whole page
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
    onTestFinished(() => {
        closing.abort();
        dispose();
        uninstall();
    });
    await changed(
        document.body,
        () => document.body.querySelector("[role=alert]") !== null,
        SHOW_TIME,
    );

    // expect the served error view, hydrated in place
    const hydrated = document.body.querySelector("[role=alert]")?.outerHTML;
    const refused =
        "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: FamilyError: note 'notes' is forbidden: ada cannot read";
    expect([served !== undefined, hydrated === served, warn.mock.calls, contained]).toEqual([
        true,
        true,
        [],
        [refused],
    ]);
});
