import { AuthorizationDetail } from "@destack/access";
import { ACCESS_TOKEN_TYPE, AccessToken } from "@destack/access/token";
import { Jwt } from "@destack/identity";
import { present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { account } from "../object/account.ts";
import accountPackage from "../package.ts";
import { TestAccount } from "../test/index.ts";
import { SECOND_MILLISECONDS } from "../authentication/token.ts";

/** How far the store's clock runs ahead of the wall clock in the test: one day. */
const AHEAD_MILLISECONDS = 86_400_000;

test("answer an exchanged token's expiry", async () => {
    // exchange a person's token for a package once the store's clock runs a day ahead of the wall clock
    await using accounts = await TestAccount.open();
    const person = await accounts.signIn("ada@example.test");
    await accounts.simulation.jump(accounts.clock.now() + AHEAD_MILLISECONDS);
    const exchanged = await accounts.issuer.exchange(await person.token(), accountPackage.id, {});

    // answer the signed token's expiry, in milliseconds
    const { exp } = Jwt.claims(exchanged.accessToken);
    expect(exchanged.expiresAt).toBe(present(exp, "the token's expiry") * SECOND_MILLISECONDS);
});

test("narrow an exchanged token", async () => {
    // exchange a person's token for a package to read alone, and as a whole
    await using accounts = await TestAccount.open();
    const person = await accounts.signIn("ada@example.test");
    const read = await person.exchange(accountPackage.id, { access: "read" });
    const whole = await person.exchange(accountPackage.id);

    // sign the read-only one's credential as reading alone, and the whole one's without a limit
    expect([accessOf(read.accessToken), accessOf(whole.accessToken)]).toEqual(["read", "whole"]);
});

test("refuse to exchange a limited token", async () => {
    // sign a person's token again, limited to reading one account
    await using accounts = await TestAccount.open();
    const person = await accounts.signIn("ada@example.test");
    const presented = await person.token();
    const claims = Jwt.claims(presented.token);
    const limit = AuthorizationDetail.group([
        { permission: account.permission("read"), objectId: "account-1" },
    ]);
    const limited = await accounts.keystore.sign(
        accounts.database,
        Scope.universe.id,
        { ...claims, authorization_details: limit },
        { typ: ACCESS_TOKEN_TYPE },
    );

    expect(
        await refusal(
            accounts.issuer.exchange({ ...presented, token: limited }, accountPackage.id, {}),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "CLIENT_INVALID",
        "the token endpoint refused the request: unauthorized_client: acting on behalf is forbidden: the caller is limited to its permissions",
    ]);
});

/** Read what a token's credential lets its caller do, whole for no limit. */
function accessOf(token: string): string {
    return AccessToken.parse(Jwt.claims(token)).caller.credential.access ?? "whole";
}
