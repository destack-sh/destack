import { expect, test } from "@destack/test";
import { FileResponse } from "./response.ts";

/** Request five bytes with some headers. */
function answer(headers: Record<string, string>, method = "GET"): Response {
    const request = new Request("https://notes.example/a.txt", { headers, method });
    const file = new Blob(["hello"]);

    return FileResponse.of(request, new Headers({ etag: '"one"' }), 5, ({ offset, length }) =>
        file.slice(offset, offset + length),
    );
}

test("answer a file, its ranges and its version", async () => {
    // request it whole, in ranges, by its version and its headers alone
    const answers = [
        answer({}),
        answer({ range: "bytes=1-2" }),
        answer({ range: "bytes=-2" }),
        answer({ range: "bytes=9-" }),
        answer({ "if-none-match": 'W/"one", "two"' }),
        answer({ "if-none-match": '"two"' }),
        answer({}, "HEAD"),
    ];
    const read = answers.map(async (each) => [
        each.status,
        each.headers.get("content-range"),
        await each.text(),
    ]);

    expect(await Promise.all(read)).toEqual([
        [200, null, "hello"],
        [206, "bytes 1-2/5", "el"],
        [206, "bytes 3-4/5", "lo"],
        [416, "bytes */5", ""],
        [304, null, ""],
        [200, null, "hello"],
        [200, null, ""],
    ]);
});

test("read the caching a server wrote", () => {
    const written = [
        FileResponse.cacheControl("immutable", "public"),
        FileResponse.cacheControl("revalidate", "private"),
        FileResponse.cacheControl("revalidate"),
        "no-store",
    ];

    expect(
        written.map((each) => FileResponse.caching(new Headers({ "cache-control": each }))),
    ).toEqual(["immutable", "revalidate", "revalidate", undefined]);
});
