import { expect, test } from "@destack/test";
import { BetterAuthRefusal } from "./refusal.ts";

test("answer a limited rate with its wait", async () => {
    // refuse as Better Auth's rate limiter does
    const limited = Response.json(
        { message: "Too many requests. Please try again later." },
        { status: 429, headers: { "x-retry-after": "42" } },
    );
    const answered = await BetterAuthRefusal.failure(limited, "/sign-in/email-otp");

    // expect the account's reason, and the wait in milliseconds
    expect([answered.status, await answered.json()]).toEqual([
        429,
        {
            code: "TOO_MANY_REQUESTS",
            reason: "RATE_EXHAUSTED",
            domain: "@destack/account",
            message: "path '/sign-in/email-otp' exceeds its rate",
            retryAfter: 42_000,
        },
    ]);
});
