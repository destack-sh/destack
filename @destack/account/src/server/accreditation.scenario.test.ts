import accountPackage from "../package.ts";
import { Account, account } from "../object/account.ts";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { TestAccount, OPERATOR_EMAIL, STRANGER_EMAIL } from "../test/index.ts";

test("accredit a publisher", async () => {
    // accredit the stranger's account as the operator, refused to the stranger
    await using fixture = await TestAccount.open();
    const operator = (await fixture.signIn(OPERATOR_EMAIL)).client(accountPackage);
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const strangers = stranger.client(accountPackage);
    const publisher = account.reference(stranger.id, Account.personal(stranger.id));
    const created = await operator.accreditation.create({ account: publisher });
    const refused = await refusal(strangers.accreditation.create({ account: publisher }));

    // list and withdraw it
    const listed = await strangers.accreditation.findMany({ scope: Scope.universe.id });
    await operator.accreditation.delete({ id: created.id });
    const withdrawn = await strangers.accreditation.findMany({ scope: Scope.universe.id });

    // show the accreditation and deny the stranger's
    expect({
        listed: listed.map((row) => row.account.id),
        refused,
        withdrawn,
    }).toEqual({
        listed: [publisher.id],
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'accreditation.accredit' is forbidden: user 'universe/${stranger.id}' cannot accredit a new accreditation in 'universe'`,
        ],
        withdrawn: [],
    });
});
