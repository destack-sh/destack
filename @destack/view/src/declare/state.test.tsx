import { expect, test } from "@destack/test";
import { ViewState } from "./state.ts";

/** Request a page as a browser marks it, by its fetch mode and destination. */
function requested(mode: string, destination: string): Request {
    return new Request("http://notes--home--ada.localhost/", {
        headers: { "sec-fetch-mode": mode, "sec-fetch-dest": destination },
    });
}

test("read navigations in tabs and frames", () => {
    // load a page, fetch from one, and load a frame
    expect([
        ViewState.navigation(requested("navigate", "document")),
        ViewState.navigation(requested("cors", "empty")),
        ViewState.navigation(requested("navigate", "iframe")),
    ]).toEqual(["document", undefined, "frame"]);
});
