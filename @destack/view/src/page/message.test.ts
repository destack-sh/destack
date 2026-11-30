import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { ViewEvent } from "./message.ts";

/** The origin of the view a host frames in these cases. */
const VIEW_ORIGIN = "https://tasks.example.test";

test("read a framed view's events from its origin only", () => {
    // read the title from the view's origin, passing by another origin's and other protocols' data
    const title: ViewEvent = { destack: "title", title: "Send the estimate" };
    const received = (data: unknown, origin = VIEW_ORIGIN) =>
        new MessageEvent("message", { data, origin });
    expect([
        ViewEvent.read(received(title), VIEW_ORIGIN),
        ViewEvent.read(received(title, "https://other.example.test"), VIEW_ORIGIN),
        ViewEvent.read(received({ type: "webpackOk" }), VIEW_ORIGIN),
        ViewEvent.read(received("hello"), VIEW_ORIGIN),
    ]).toEqual([title, undefined, undefined, undefined]);
});

test("refuse a framed view's malformed event, such as a title that is no text", () => {
    // read the issue the schema raises for the title
    const malformed = new MessageEvent("message", {
        data: { destack: "title", title: 42 },
        origin: VIEW_ORIGIN,
    });
    let issues: unknown;
    try {
        ViewEvent.read(malformed, VIEW_ORIGIN);
    } catch (error) {
        issues =
            error instanceof schema.Error
                ? error.issues.map(({ path, code }) => [path, code])
                : error;
    }

    expect(issues).toEqual([[["title"], "invalid_type"]]);
});
