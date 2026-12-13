import { AccessToken } from "@destack/access/token";
import { Jwt } from "@destack/identity";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import accountPackage from "../package.ts";
import { TestAccount } from "../test/server.ts";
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

/** Read what a token's credential lets its caller do, whole for no limit. */
function accessOf(token: string): string {
    return AccessToken.parse(Jwt.claims(token)).caller.credential.access ?? "whole";
}
