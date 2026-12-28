import { expect, test } from "@destack/test";
import { template } from "./runtime.ts";

test("create elements in the page", () => {
    // clone an element, and one inside a wrapper
    const elements = [template("<p><b>one</b></p>")(), template("<svg><g></g></svg>", 2)()];

    // read their names and windows before they are inserted
    expect(
        elements.map((element) => [
            element.localName,
            element.isConnected,
            element.ownerDocument.defaultView === window,
        ]),
    ).toEqual([
        ["p", false, true],
        ["g", false, true],
    ]);
});
