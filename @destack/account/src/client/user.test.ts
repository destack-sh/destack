import { TokenCache } from "@destack/access/token";
import { Base64Url } from "@destack/identity";
import { Bookmark } from "@destack/object/client";
import { TEST_START, testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import accountPackage from "../package.ts";
import { Issuer } from "./issuer.ts";
import { UserIdentity } from "./user.ts";

/** The signed-in person. */
const USER = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-0000000000e2");

/** An unsigned account token of the person, lapsing an hour past the test's start. */
const ACCOUNT_TOKEN = `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify({ exp: TEST_START / 1000 + 3600 }))}.`;

test("prove the user to a proven origin without issuing a token", async () => {
    // act as a user whose issuer refuses every call, counting the account tokens issued
    await using simulation = testSimulation();
    const environment = simulation.environment("user");
    const issued: string[] = [];
    const issuer = new Issuer(
        "https://accounts.destack.test/oauth",
        async () => new Response(null, { status: 500 }),
        environment,
        new Bookmark(),
    );
    const tokens = {
        cache: new TokenCache(),
        issue: async () => {
            issued.push("account");

            return ACCOUNT_TOKEN;
        },
    };
    const user = new UserIdentity(USER, issuer, tokens, new Map(), environment).withProof(
        "https://machine.destack.test",
        async () => "proof",
    );

    // call the proven origin, then the universe
    const authorization = async (url: string) =>
        (await user.authorize(new Request(url), accountPackage.id, {})).headers.get(
            "authorization",
        );
    const proven = await authorization("https://machine.destack.test/a");
    const universe = await authorization("https://destack.test/a");

    // send the proof to the machine, and the account token to the universe alone
    expect({ proven, universe, issued }).toEqual({
        proven: "Bearer proof",
        universe: `Bearer ${ACCOUNT_TOKEN}`,
        issued: ["account"],
    });
});
