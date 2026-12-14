import { AccessError } from "@destack/access";
import { DatabaseError } from "@destack/db";
import { expect, refusal, test } from "@destack/test";
import { OAuthError } from "../authentication/token.ts";
import { TokenEndpoint } from "./token.ts";

test("classify grant failures", async () => {
    // read a refusal, an OAuth error and an outage
    const outage = DatabaseError.of(
        "CONNECTION_UNAVAILABLE",
        "the database connection is unavailable: the database closed",
    );
    const pending = OAuthError.of(
        "AUTHORIZATION_INVALID",
        "authorization is invalid: the person has yet to decide",
    );
    const refused = TokenEndpoint.refusal(
        AccessError.of("ASSERTION_UNAUTHENTICATED", "authentication required: assertion expired"),
    );

    expect([
        await refusal(Promise.reject(refused)),
        TokenEndpoint.refusal(pending),
        TokenEndpoint.refusal(outage),
    ]).toEqual([
        ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED", "authentication required: assertion expired"],
        pending,
        outage,
    ]);
});
