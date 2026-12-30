import { destackTheme } from "@destack/theme/declare";
import { ActionRegistry } from "../page/action.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { expect, test, vi } from "@destack/test";
import { flush } from "solid-js";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { testBrowser } from "../test/browser.ts";
import { installHydration, wait } from "../test/dom.ts";
import { hydrateIsland, islandSlot } from "./hydrate.ts";
import { present } from "@destack/schema";
import { renderOnServer } from "../test/hydration.ts";
import { PackageVersion } from "@destack/package";
import { Choice, Counter, Disclosure } from "./island.fixture.tsx";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The package the island records its telemetry for. */
const PAGE_PACKAGE = PackageVersion.parse({
    id: "package-019f7480-0000-7000-8000-0000000000c1",
    name: "@example/islands",
    version: "2026.9.0",
});

/** The server's HTML of the page whose counter alone hydrates, and of the page of a select. */
const { Page: html = "", ChoicePage: choice = "" } = await renderOnServer(
    "src/static/island.fixture.tsx",
);

test("hydrate an island alone", async () => {
    // collect the warnings hydration gives for nodes it misses
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // hydrate the island's root under the bootstrap the page's hydration script installs, then click it twice
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const root = present(
        container.querySelector<HTMLElement>('[data-island="/src/islands/counter.tsx"]'),
        "the island root",
    );
    const uninstall = installHydration(container);
    const dispose = hydrateIsland(
        root,
        Counter,
        { start: 3 },
        {
            isOutdated: () => false,
            package: PAGE_PACKAGE,
            environment: testBrowser(),
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        },
    );
    await wait(0);
    flush();
    const button = present(root.querySelector("button"), "the counter");
    button.click();
    flush();
    button.click();
    flush();
    const warnings = [...warn.mock.calls];
    const text = container.textContent;
    warn.mockRestore();
    dispose();
    uninstall();

    // keep the page's heading as plain HTML, and count in the island
    expect({ html, text, warnings }).toEqual({
        html: [
            "<main><h1>Static</h1><!--$-->",
            '<div data-island="/src/islands/counter.tsx" data-island-id="/src/islands/counter.tsx#0" data-island-properties="{&quot;start&quot;:3}" style="display:contents">',
            "<button _hk=/src/islands/counter.tsx#0000000100100>Count: <!--$-->3<!--/--></button>",
            "</div><!--/-->",
            '<!--$--><div data-island="/src/islands/disclosure.tsx" data-island-id="/src/islands/disclosure.tsx#1" data-island-properties="{&quot;label&quot;:&quot;More&quot;}" data-island-children="" style="display:contents">',
            "<section _hk=/src/islands/disclosure.tsx#1000000100100><button><!--$-->More<!--/-->: <!--$-->open<!--/--></button>",
            '<!--$--><div data-island-slot style="display:contents"><p>Static <b>text</b></p></div><!--/--></section>',
            "</div><!--/--></main>",
        ].join(""),
        text: "StaticCount: 5More: openStatic text",
        warnings: [],
    });
});

test("hydrate around server children", async () => {
    // hydrate the disclosure's root with its slot, then close and open it
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const root = present(
        container.querySelector<HTMLElement>('[data-island="/src/islands/disclosure.tsx"]'),
        "the disclosure's root",
    );
    const uninstall = installHydration(container);
    const dispose = hydrateIsland(
        root,
        Disclosure,
        { label: "More", children: islandSlot(root) },
        {
            isOutdated: () => false,
            package: PAGE_PACKAGE,
            environment: testBrowser(),
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        },
    );
    await wait(0);
    flush();
    const button = present(root.querySelector("button"), "the disclosure's button");
    button.click();
    flush();
    const closed = root.textContent;
    button.click();
    flush();
    const warnings = [...warn.mock.calls];
    const section = root.innerHTML;
    warn.mockRestore();
    dispose();
    uninstall();
    container.remove();

    // show its static children again
    expect({ closed, section, warnings }).toEqual({
        closed: "More: closed",
        section:
            '<section _hk="/src/islands/disclosure.tsx#1000000100100"><button><!--$-->More<!--/-->: <!--$-->open<!--/--></button><!--$--><div data-island-slot="" style="display:contents"><p>Static <b>text</b></p></div><!--/--></section>',
        warnings: [],
    });
});

test("hydrate an island after another", async () => {
    // hydrate the counter, and the disclosure once Solid ended the page's hydration
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const uninstall = installHydration(container);
    const page = {
        isOutdated: () => false,
        package: PAGE_PACKAGE,
        environment: testBrowser(),
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    };
    const find = (name: string) =>
        present(
            container.querySelector<HTMLElement>(`[data-island="/src/islands/${name}.tsx"]`),
            `the root of ${name}`,
        );
    const counter = find("counter");
    const disclosure = find("disclosure");
    const served = disclosure.querySelector("button");
    const disposeCounter = hydrateIsland(counter, Counter, { start: 3 }, page);
    flush();
    await wait(10);
    const disposeDisclosure = hydrateIsland(
        disclosure,
        Disclosure,
        { label: "More", children: islandSlot(disclosure) },
        page,
    );
    flush();
    await wait(10);

    // press both
    present(counter.querySelector("button"), "the counter").click();
    present(served, "the served button").click();
    flush();
    const warnings = [...warn.mock.calls];
    const observed = {
        isServed: disclosure.querySelector("button") === served,
        text: container.textContent,
        warnings,
    };
    warn.mockRestore();
    disposeDisclosure();
    disposeCounter();
    uninstall();
    container.remove();

    // keep the served button, and answer both presses
    expect(observed).toEqual({
        isServed: true,
        text: "StaticCount: 4More: closed",
        warnings: [],
    });
});

test("hydrate a select's option past the browser's copy of it", async () => {
    // copy the chosen option as a browser does while it parses the page
    const container = document.createElement("div");
    container.innerHTML = choice;
    document.body.append(container);
    const root = present(
        container.querySelector<HTMLElement>('[data-island="/src/islands/choice.tsx"]'),
        "the choice's root",
    );
    const option = present(root.querySelector("option b"), "the option's content");
    const copies = present(root.querySelector("selectedcontent"), "the select's copy");
    copies.append(option.cloneNode(true));

    // hydrate the select, then change the option's content
    const uninstall = installHydration(container);
    const dispose = hydrateIsland(
        root,
        Choice,
        {},
        {
            isOutdated: () => false,
            package: PAGE_PACKAGE,
            environment: testBrowser(),
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        },
    );
    await wait(0);
    flush();
    present(root.querySelector<HTMLElement>("section > button"), "the button").click();
    flush();
    const texts = [option.textContent, option.isConnected, copies.textContent];
    dispose();
    uninstall();
    container.remove();

    expect(texts).toEqual(["2", true, "1"]);
});
