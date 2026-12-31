import { Failure } from "@destack/error";
import { Base64Url } from "@destack/identity";
import type { Fetch } from "@destack/object";
import { testSimulation } from "@destack/object/test";
import { PackageId } from "@destack/package";
import { expect, refusal, test } from "@destack/test";
import { IssuerCredential } from "./credential.ts";

/** The package whose token a principal asks for. */
const AUDIENCE = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

/** Write an unsigned token with an expiry in seconds. */
function tokenOf(exp: number): string {
    return `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify({ exp }))}.`;
}

test("ask a busy issuer again with a new assertion once the first expired", async () => {
    // sign assertions of a minute, and leave the first request without an answer
    await using simulation = testSimulation({ start: 0 });
    const { clock } = simulation;
    const environment = simulation.environment("machine");
    const granted = tokenOf(3600);
    const asked: (string | null)[] = [];
    const answer: Fetch = async (request) => {
        const { signal } = request;
        asked.push(new URLSearchParams(await request.text()).get("assertion"));
        if (asked.length > 1) {
            return Response.json({ access_token: granted, token_type: "Bearer", expires_in: 3600 });
        }

        return await new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    };
    const signer = { assert: async () => tokenOf(clock.now() / 1000 + 60) };
    const issuer = "https://accounts.destack.test/oauth";
    const credential = new IssuerCredential(signer, issuer, answer, environment);

    // ask, wait until the assertion expires, then ask again
    const waiting = credential.token(AUDIENCE, {}).then(
        () => "granted",
        (error: unknown) => [clock.now(), Failure.isTransient(Failure.of(error))],
    );
    await simulation.run(61_000);
    const first = await waiting;
    const second = await credential.token(AUDIENCE, {});

    // expect a transient failure at the expiry, then the token for another assertion
    expect({ first, second, asked }).toEqual({
        first: [60_000, true],
        second: granted,
        asked: [tokenOf(60), tokenOf(121)],
    });
});

test("retry a refused assertion", async () => {
    // refuse one assertion as signed ahead of the issuer's clock, and one for an unknown target
    await using simulation = testSimulation({ start: 0 });
    const refusals = [
        { error: "invalid_grant", error_description: "assertion issued in the future" },
        { error: "invalid_target", error_description: "target is unknown" },
    ];
    const credential = new IssuerCredential(
        { assert: async () => tokenOf(60) },
        "https://accounts.destack.test/oauth",
        async () => Response.json(refusals.shift(), { status: 400 }),
        simulation.environment("machine"),
    );

    // expect only the assertion's refusal as unavailable
    const answers = [
        await refusal(credential.token(AUDIENCE, {})),
        await refusal(credential.token(AUDIENCE, {})),
    ];
    expect(answers).toEqual([
        ["SERVICE_UNAVAILABLE", "ISSUER_UNAVAILABLE", "assertion issued in the future"],
        ["BAD_REQUEST", "TARGET_INVALID", "target is unknown"],
    ]);
});
