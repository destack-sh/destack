import { expect, onTestFinished, test, vi } from "@destack/test";
import { hydrate } from "@solidjs/web";
import { ViewPage } from "../static/page.ts";
import { testBrowser } from "../test/browser.ts";
import { changed, installHydration } from "../test/dom.ts";
import { serveOnServer } from "../test/hydration.ts";
import { mount, view } from "./refused.fixture.tsx";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The milliseconds the browser takes at most to show the refusal once hydrated. */
const SHOW_TIME = 1000;

/** The first line of each error the server logs, such as the render it contains. */
const contained: string[] = [];
/** The spy taking the server's logged errors. */
const log = vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    contained.push(String(message).split("\n")[0] ?? "");
});
/** The page its server was refused the notes for, compiled once before the test. */
const html = await serveOnServer("src/scope/refused.fixture.tsx").finally(() => log.mockRestore());

test("hydrate a refused query's error in place", async () => {
    // load the page as the document
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.remove();
    document.append(document.adoptNode(parsed.documentElement));
    const served = document.body.querySelector("main")?.outerHTML;

    // hydrate the whole page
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
    await changed(document.body, () => document.body.querySelector("main") !== null, SHOW_TIME);

    // keep the served error view in the document, hydrated on its keys, the refusal contained on the server
    // NOTE #Suspicious: the server reports the one contained refusal three times, once per render pass?
    const hydrated = document.body.querySelector("main")?.outerHTML;
    const refused =
        "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: Failure: note 'notes' is forbidden: ada cannot read";
    expect([served !== undefined, hydrated === served, warn.mock.calls, contained]).toEqual([
        true,
        true,
        [],
        [refused, refused, refused],
    ]);
});
