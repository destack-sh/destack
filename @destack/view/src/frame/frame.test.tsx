import { expect, test } from "@destack/test";
import { render } from "../test/dom.ts";
import type { ViewEvent } from "../page/message.ts";
import { Frame } from "./frame.tsx";

/** Post a view's event to the page's window, as if a window sent it from the tasks origin. */
function post(data: ViewEvent, source: Window | null | undefined): void {
    window.dispatchEvent(
        new MessageEvent("message", {
            data,
            origin: "http://tasks--home--ada.localhost:4100",
            source: source ?? null,
        }),
    );
}

test("take the framed view's own events, passing other windows' by", () => {
    // frame the space's tasks, keeping each event it hands on
    const taken: ViewEvent[] = [];
    const { container } = render(() => (
        <Frame
            address={{ space: "@ada/home", installation: "tasks", view: "tasks", path: "/" }}
            title="Tasks"
            onEvent={(event) => taken.push(event)}
        />
    ));
    const frame = container.querySelector("iframe");

    // post a title from the frame's window, then another from the page's own window
    post({ destack: "title", title: "Open tasks" }, frame?.contentWindow);
    post({ destack: "title", title: "Not from the frame" }, window);

    expect([frame?.contentWindow === null, taken]).toEqual([
        false,
        [{ destack: "title", title: "Open tasks" }],
    ]);
});
