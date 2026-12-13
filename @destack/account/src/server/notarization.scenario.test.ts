import accountPackage from "../package.ts";
import { PackageId } from "@destack/package";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { TestAccount, OPERATOR_EMAIL, STRANGER_EMAIL } from "../test/server.ts";

/** A release of notes in its publisher's space. */
const RELEASE = {
    packageId: PackageId.parse("package-019f5530-8000-7000-8000-000000000a01"),
    type: "release",
    scope: "space-019f5530-8000-7000-8000-000000000a02",
    id: "release-019f5530-8000-7000-8000-000000000a03",
};

test("notarize a release", async () => {
    // notarize a release as the operator
    await using fixture = await TestAccount.open();
    const operator = (await fixture.signIn(OPERATOR_EMAIL)).client(accountPackage);
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const strangers = stranger.client(accountPackage);
    const created = await operator.notarization.create({ release: RELEASE });
    const refused = await refusal(strangers.notarization.create({ release: RELEASE }));

    // list and withdraw it
    const listed = await strangers.notarization.findMany({ scope: Scope.universe.id });
    await operator.notarization.delete({ id: created.id });
    const withdrawn = await strangers.notarization.findMany({ scope: Scope.universe.id });

    // show the notarization and deny the stranger's
    expect({
        listed: listed.map((row) => row.release),
        refused,
        withdrawn,
    }).toEqual({
        listed: [RELEASE],
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'notarization.notarize' is forbidden: user 'universe/${stranger.id}' cannot notarize a new notarization in 'universe'`,
        ],
        withdrawn: [],
    });
});
