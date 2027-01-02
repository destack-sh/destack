import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineRoute, defineView } from "../declare/view.ts";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { Outlet } from "./outlet.tsx";
import { useLink } from "./link.tsx";
import { useLocation } from "./location.ts";
import { flush } from "../solid/reactive.ts";
import { ViewContent } from "../page/mount.ts";

test("move the page on a plain click alone", async () => {
    // link from a view's start to its archive
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({ default: () => <p>Archive</p> }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p>Start</p> }),
            }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ route: archive, parameters: {} })}>Archive</a>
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
    await notes.preload();
    const environment = testBrowser();
    const { container } = render(() => <ViewContent view={notes} />, { environment });
    const anchor = container.querySelector("a");

    // click with a modifier, which the browser opens, then plainly, which moves the page
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    anchor?.dispatchEvent(modified);
    const before = new URL(environment.navigation.currentEntry.url).pathname;
    const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    anchor?.dispatchEvent(plain);
    const after = new URL(environment.navigation.currentEntry.url).pathname;

    expect({
        href: anchor?.getAttribute("href"),
        modified: { isPrevented: modified.defaultPrevented, path: before },
        plain: { isPrevented: plain.defaultPrevented, path: after },
    }).toEqual({
        href: "/archive",
        modified: { isPrevented: false, path: "/" },
        plain: { isPrevented: true, path: "/archive" },
    });
});

test("step back to the entry behind through a link above the page", async () => {
    // link from an archive up to the start of its view
    const start = defineRoute("/", {
        title: t`Start`,
        component: async () => ({ default: () => <p>Start</p> }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            start,
            defineRoute("/archive", {
                title: t`Archive`,
                component: async () => ({ default: () => <p>Archive</p> }),
            }),
            defineRoute("/trash", {
                title: t`Trash`,
                component: async () => ({ default: () => <p>Trash</p> }),
            }),
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);
                const [, navigate] = useLocation(notes);
                const previous = () => navigate.previous();

                return (
                    <>
                        <a {...link.up({ route: start, parameters: {} })}>Start</a>
                        <output>{`${previous()?.path} ${previous()?.query.layout}`}</output>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive", "/trash"] }),
        },
    });
    await notes.preload();
    const environment = testBrowser();
    const { navigation } = environment;
    const { container } = render(() => <ViewContent view={notes} />, { environment });
    const shown = () => {
        flush();

        return container.querySelector("output")?.textContent;
    };
    const click = () => {
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
        container.querySelector("a")?.dispatchEvent(event);
        const { url, index } = navigation.currentEntry;

        return `${new URL(url).pathname}${new URL(url).search} ${String(index)}`;
    };

    // go up with the start behind, as the person left it, then with the archive behind
    navigation.navigate("/?layout=board", { history: "replace" });
    const first = shown();
    navigation.navigate("/archive");
    await expect.poll(shown).toBe("/ board");
    const behind = click();
    navigation.navigate("/archive");
    navigation.navigate("/trash");
    const added = click();

    expect({ first, behind, added }).toEqual({
        first: "undefined undefined",
        behind: "/?layout=board 0",
        added: "/ 3",
    });
});
