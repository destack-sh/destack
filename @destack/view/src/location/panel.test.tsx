import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineScreen, defineView } from "../declare/view.ts";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { PanelOutlet } from "./panel.tsx";
import { loadView } from "../page/mount.ts";

test("show one of a view's panels", async () => {
    // declare notes with a start panel and an end panel, drawing only the end one
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        screens: [defineScreen("/", { component: async () => ({ default: () => <p>Start</p> }) })],
        panels: [
            {
                name: "navigation",
                title: t`Folders`,
                region: "start",
                component: async () => ({ default: () => <p>Folders</p> }),
            },
            {
                name: "outline",
                title: t`Outline`,
                region: "end",
                component: async () => ({ default: () => <p>Headings</p> }),
            },
        ],
        component: async () => ({ default: () => <PanelOutlet view={notes} name="outline" /> }),
    });
    const Root = await loadView(notes);
    const { container } = render(() => <Root />, { environment: testBrowser() });

    await expect.poll(() => container.textContent).toBe("Headings");
});
