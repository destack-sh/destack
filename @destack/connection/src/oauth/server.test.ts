import { expect, refusal, test } from "@destack/test";
import { AuthorizationServer } from "./server.ts";

test("refuse resource metadata that is not JSON", async () => {
    expect(await refusal(AuthorizationServer.discover("https://mcp.example.com/", page))).toEqual([
        "BAD_GATEWAY",
        "RESPONSE_UNREACHABLE",
        "could not read JSON from 'https://mcp.example.com'",
    ]);
});

test("pass on a failed read of resource metadata", async () => {
    // answer with a body whose stream fails
    const failure = new TypeError("stream failed");
    const body = new ReadableStream({ start: (controller) => controller.error(failure) });
    const fetch = async () => new Response(body, { status: 200 });

    await expect(AuthorizationServer.discover("https://mcp.example.com/", fetch)).rejects.toBe(
        failure,
    );
});

/** Answer every request with an HTML page. */
async function page(): Promise<Response> {
    return new Response("<html></html>", { status: 200 });
}
