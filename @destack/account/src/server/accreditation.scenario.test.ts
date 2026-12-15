import accountPackage from "../package.ts";
import { Account, account } from "../object/account.ts";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { present } from "@destack/schema";
import { TestAccount, OPERATOR_EMAIL, PLATFORM_HANDLE, STRANGER_EMAIL } from "../test/index.ts";

test("accredit a publisher", async () => {
    // read the platform's account, accredited at the universe's birth
    await using fixture = await TestAccount.open();
    const platform = await Account.byHandle(fixture.database.snapshot(), PLATFORM_HANDLE);
    const platformId = present(platform, "the platform's account").id;

    // accredit the stranger's account as the operator, refused to the stranger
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

    // show both accreditations, deny the stranger's, and keep the platform's after the withdrawal
    expect({
        listed: listed.map((row) => row.account.id),
        refused,
        withdrawn: withdrawn.map((row) => row.account.id),
    }).toEqual({
        listed: [platformId, publisher.id],
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'accreditation.accredit' is forbidden: user 'universe/${stranger.id}' cannot accredit a new accreditation in 'universe'`,
        ],
        withdrawn: [platformId],
    });
});
