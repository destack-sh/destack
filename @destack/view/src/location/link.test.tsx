import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineScreen, defineView } from "../declare/view.ts";
import { FALLBACKS } from "../page/fallback.tsx";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { Outlet } from "./outlet.tsx";
import { useLink } from "./link.tsx";

test("move the page on a plain click alone", async () => {
    // link from a view's start to its archive
    const archive = defineScreen("/archive", {
        component: async () => ({ default: () => <p>Archive</p> }),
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
    const environment = testBrowser();
    const { container } = render(() => <Root />, { environment });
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
