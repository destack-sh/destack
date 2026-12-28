import { expect, test } from "@destack/test";
import { copyRequest } from "./request.ts";

test("replace request headers", () => {
    // strip every header of a request in place and on another URL, and replace one of another
    const sent = new Request("https://egress.test/a", {
        headers: { authorization: "Bearer secret", cookie: "c" },
    });
    const emptied = copyRequest(sent, { headers: new Headers() });
    const inPlace = copyRequest(sent, { headers: { accept: "text/plain" } });
    const stripped = copyRequest(sent, { headers: new Headers() }, "https://api.test/b");
    const replaced = copyRequest(stripped, { headers: { accept: "text/plain" } });

    expect({
        emptied: [emptied.url, [...emptied.headers]],
        inPlace: [inPlace.url, [...inPlace.headers]],
        stripped: [stripped.url, [...stripped.headers]],
        replaced: [...replaced.headers],
    }).toEqual({
        emptied: ["https://egress.test/a", []],
        inPlace: ["https://egress.test/a", [["accept", "text/plain"]]],
        stripped: ["https://api.test/b", []],
        replaced: [["accept", "text/plain"]],
    });
});
