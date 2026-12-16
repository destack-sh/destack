import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineScreen, defineView } from "../declare/view.ts";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { PanelOutlet } from "./panel.tsx";
import { ViewContent } from "../page/mount.ts";

test("show one of a view's panels", async () => {
    // declare notes with a start panel and an end panel, drawing only the end one
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        screens: [
            defineScreen("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p>Start</p> }),
            }),
        ],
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
    await notes.preload();
    const { container } = render(() => <ViewContent view={notes} />, {
        environment: testBrowser(),
    });

    await expect.poll(() => container.textContent).toBe("Headings");
});
