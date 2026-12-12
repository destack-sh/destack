import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { OAuthRefusal } from "./error.ts";

/** Read an OAuth refusal into its failure fields and OAuth error code. */
function read(error: string, description?: string) {
    const refused = OAuthRefusal.of(error, description);
    const failure = Failure.of(refused);

    return [
        failure.reason,
        failure.message,
        Failure.isTransient(failure),
        OAuthRefusal.code(refused),
    ];
}

test("read OAuth errors as denials or server failures", () => {
    // read a denial, a server fault and an outage, one without its description
    expect([
        read("invalid_grant", "the code expired"),
        read("server_error", "the database is down"),
        read("temporarily_unavailable"),
    ]).toEqual([
        ["AUTHORIZATION_DENIED", "the code expired", false, "invalid_grant"],
        ["SERVER_UNREACHABLE", "the database is down", true, undefined],
        ["SERVER_UNAVAILABLE", "temporarily_unavailable", true, undefined],
    ]);
});
