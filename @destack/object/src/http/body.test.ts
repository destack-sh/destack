import { expect, refusal, test } from "@destack/test";
import { RequestBody } from "./body.ts";

/** Build a request with a body. */
function post(body: string, headers: Record<string, string> = {}): Request {
    return new Request("https://host/journal", { method: "POST", body, headers });
}

test("read bounded JSON", async () => {
    expect(await RequestBody.json(post('{"calls":[]}'), "a journal batch", 64)).toEqual({
        calls: [],
    });
});

test("read empty bodies", async () => {
    // post with no body, as a client binding its key sends
    const request = new Request("https://example.com/client/bind", { method: "POST" });
    expect(await RequestBody.bytes(request, "a bind")).toEqual(new Uint8Array(0));
});

test("refuse oversized bodies", async () => {
    const body = "x".repeat(65);
    expect(await refusal(RequestBody.text(post(body), "a journal batch", 64))).toEqual([
        "BAD_REQUEST",
        "BODY_SIZE_INVALID",
        "'a journal batch' is invalid: exceeds 64 bytes",
    ]);
    expect(
        await refusal(
            RequestBody.text(post("{}", { "content-length": "65" }), "a journal batch", 64),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "BODY_SIZE_INVALID",
        "'a journal batch' is invalid: exceeds 64 bytes",
    ]);
});
