import { Failure } from "@destack/error";
import { expect, refusal, test } from "@destack/test";
import { TokenResponse } from "./token.ts";

/** Answer a token endpoint's refusal as a status and a JSON or text body. */
function answered(status: number, body: unknown): Response {
    return typeof body === "string"
        ? new Response(body, { status })
        : Response.json(body, { status });
}

test("classify token refusals", async () => {
    // read refusals with an OAuth error, with and without a description, and answers without one
    const grant = { error: "invalid_grant", error_description: "assertion has no standing key" };
    const refusals = await Promise.all(
        [
            answered(400, grant),
            answered(401, { error: "invalid_client" }),
            answered(400, { error: "access_denied", error_description: "machine is disabled" }),
            answered(400, { error: "server_busy" }),
            answered(404, "not found"),
            answered(500, "upstream failed"),
            answered(503, "starting"),
            answered(429, "slow down"),
        ].map(async (response) =>
            refusal(Promise.reject(await TokenResponse.refusal(response, 0))),
        ),
    );

    expect(refusals).toEqual([
        [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: assertion has no standing key",
        ],
        [
            "UNAUTHORIZED",
            "CLIENT_UNAUTHENTICATED",
            "the token endpoint refused the request: invalid_client",
        ],
        [
            "BAD_REQUEST",
            "CONSENT_INVALID",
            "the token endpoint refused the request: access_denied: machine is disabled",
        ],
        [
            "INTERNAL_SERVER_ERROR",
            "ISSUER_BROKEN",
            `could not call the token endpoint: 400 '{"error":"server_busy"}'`,
        ],
        ["NOT_FOUND", "ISSUER_NOT_FOUND", "could not call the token endpoint: 404 'not found'"],
        [
            "BAD_GATEWAY",
            "ISSUER_UNREACHABLE",
            "could not call the token endpoint: 500 'upstream failed'",
        ],
        [
            "SERVICE_UNAVAILABLE",
            "ISSUER_UNAVAILABLE",
            "could not call the token endpoint: 503 'starting'",
        ],
        [
            "SERVICE_UNAVAILABLE",
            "ISSUER_UNAVAILABLE",
            "could not call the token endpoint: 429 'slow down'",
        ],
    ]);
});

test("read token endpoint waits", async () => {
    // answer as limited with a wait of two seconds, as failing until a date, and as failing alone
    const now = Date.parse("2026-11-21T10:00:00Z");
    const waits = await Promise.all(
        [
            new Response("slow down", { status: 429, headers: { "retry-after": "2" } }),
            new Response("starting", {
                status: 503,
                headers: { "retry-after": "Sat, 21 Nov 2026 10:00:05 GMT" },
            }),
            new Response("upstream failed", { status: 500 }),
        ].map(async (response) => {
            const failure = Failure.of(await TokenResponse.refusal(response, now));

            return [failure.reason, failure.retryAfter, Failure.isTransient(failure)];
        }),
    );

    expect(waits).toEqual([
        ["ISSUER_UNAVAILABLE", 2000, true],
        ["ISSUER_UNAVAILABLE", 5000, true],
        ["ISSUER_UNREACHABLE", undefined, true],
    ]);
});
