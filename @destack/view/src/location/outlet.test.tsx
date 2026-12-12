import { t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createMemo, createSignal } from "../solid/reactive.ts";
import { For } from "../solid/flow.ts";
import { defineScreen, defineView } from "../declare/view.ts";
import { FALLBACKS } from "../page/fallback.tsx";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { Outlet } from "./outlet.tsx";
import { useLink } from "./link.tsx";

test("hold the shown screen while the next one loads", async () => {
    // show a start screen, and an archive whose rows arrive once released
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const archive = defineScreen("/archive", {
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return <p>{loaded()}</p>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        screens: [
            defineScreen("/", { component: async () => ({ default: () => <p>Start</p> }) }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ screen: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive"] }),
        },
    });
    const Root = await notes.load(FALLBACKS);
    const { container } = render(() => <Root />, { environment: testBrowser() });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("Start");

    // move to the archive, then release its rows
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    container.querySelector("a")?.dispatchEvent(click);
    await expect.poll(() => isArchiveRendered).toBe(true);
    const waiting = shown();
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");

    // keep the start screen while the archive waits, never the loading fallback
    expect(waiting).toBe("Start");
});

test("keep the shown screen's parameters while the next one loads", async () => {
    // show a folder by its name, and an archive whose rows arrive once released
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const named: (string | undefined)[] = [];
    const [count, setCount] = createSignal(0, { ownedWrite: true });
    const archive = defineScreen("/archive", {
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return <p>{loaded()}</p>;
            },
        }),
    });
    const folder = defineScreen("/folders/:folder", {
        parameters: { folder: schema.string() },
        component: async () => ({
            default: (properties: { readonly parameters: { readonly folder: string } }) => {
                // list the folder's name, as a list maps the rows its view reads
                const names = () => {
                    count();
                    named.push(properties.parameters.folder);

                    return [properties.parameters.folder];
                };

                return <For each={names()}>{(name) => <p>{name}</p>}</For>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        screens: [folder, archive],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ screen: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/folders/drafts", "/archive"] }),
        },
    });
    const Root = await notes.load(FALLBACKS);
    const environment = testBrowser();
    environment.navigation.navigate("https://example.test/folders/drafts");
    const { container } = render(() => <Root />, { environment });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("drafts");

    // move to the archive, change what the folder lists while it waits, then release its rows
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    container.querySelector("a")?.dispatchEvent(click);
    await expect.poll(() => isArchiveRendered).toBe(true);
    setCount(1);
    await Promise.resolve();
    const waiting = shown();
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");

    // read the folder's own name throughout, never the archive's parameters
    expect({ waiting, named }).toEqual({ waiting: "drafts", named: ["drafts", "drafts"] });
});

test("reset focus once the next screen settles", async () => {
    // show a start screen, and an archive whose rows arrive once released
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const archive = defineScreen("/archive", {
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return <p>{loaded()}</p>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        screens: [
            defineScreen("/", { component: async () => ({ default: () => <p>Start</p> }) }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ screen: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive"] }),
        },
    });
    const Root = await notes.load(FALLBACKS);
    const { container } = render(() => <Root />, { environment: testBrowser() });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("Start");

    // click the focused link, keeping its focus while the archive waits
    const link = present(container.querySelector("a"), "the archive's link");
    link.focus();
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await expect.poll(() => isArchiveRendered).toBe(true);
    const waiting = document.activeElement;

    // release the rows, then focus the page once the archive shows
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");
    await expect.poll(() => document.activeElement).toBe(document.body);
    expect(waiting).toBe(link);
});
