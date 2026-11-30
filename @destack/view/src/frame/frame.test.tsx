import { expect, test } from "@destack/test";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import type { ViewEvent } from "../page/message.ts";
import { Frame } from "./frame.tsx";

/** Post a view's event to the page's window, as if a window sent it from the tasks origin. */
function post(
    data: ViewEvent,
    source: Window | null | undefined,
    origin = "http://tasks--home--ada.localhost:4100",
): void {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: source ?? null }));
}

test("take the framed view's own events from its space, passing other windows' and origins' by", () => {
    // frame the space's tasks on the space's home page, keeping each event it hands on
    testBrowser().navigation.navigate("http://home--home--ada.localhost:4100/");
    const taken: ViewEvent[] = [];
    const { container } = render(() => (
        <Frame
            address={{ space: "@ada/home", installation: "tasks", view: "tasks", path: "/" }}
            title="Tasks"
            onEvent={(event) => taken.push(event)}
        />
    ));
    const frame = container.querySelector("iframe");

    // post a title from the frame's window, then one from the page's own window and one from another origin
    post({ destack: "title", title: "Open tasks" }, frame?.contentWindow);
    post({ destack: "title", title: "Not from the frame" }, window);
    post(
        { destack: "title", title: "Not from the space" },
        frame?.contentWindow,
        "https://other.example",
    );

    expect([frame?.contentWindow === null, taken]).toEqual([
        false,
        [{ destack: "title", title: "Open tasks" }],
    ]);
});
