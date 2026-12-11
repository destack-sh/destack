import accountPackage from "../package.ts";
import { Identifier, nth } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Account } from "../object/index.ts";
import { TestAccount, ids, STRANGER_EMAIL, OWNER_EMAIL } from "../test/index.ts";
import { claimNames, place } from "../test/fixture.ts";
import { Claim, Claimant } from "@destack/object";

test("claim a home name", async () => {
    // claim a space's name as the owner's home, whose identity its machine started
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const home = await fixture.personalHome(owner);
    await fixture.startIdentity(home.spaceId, home.machine);
    const row = {
        id: Identifier.create("space", fixture.environment),
        scope: home.accountId,
        name: "notes",
    };
    const snapshot = fixture.database.snapshot();
    const object = { objectId: row.id, owner: home.accountId };
    const claimant = await Claimant.of(
        place,
        object,
        row,
        snapshot,
        fixture.store.authorizer.chain,
    );
    await claimNames(fixture.as(home.spaceId), fixture.database, claimant, fixture.environment);

    // read its owner as another account's machine
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const machine = fixture.as(await fixture.enroll(Account.personal(ids.stranger), stranger));
    const { index, key } = nth(
        await Claim.list(place, row, snapshot, fixture.store.authorizer.chain),
        0,
    );
    expect(await machine.client(accountPackage).claim.owner({ index, key })).toEqual({
        objectId: row.id,
        owner: home.accountId,
        state: "active",
    });
});

test("read each machine's tunnel", async () => {
    // store an eu and a us account, each with a machine
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: european } = await fixture.createAccount(owner);
    const { id: american } = await fixture.createAccount(owner, "us");
    const tunnel = async (accountId: Identifier<"account">, region: string) => {
        const declared = await fixture.declareManagedMachine(accountId, region);
        const client = fixture.as(declared).client(accountPackage);

        return (await client.machine.tunnel({ accountId, id: declared.machineId })).url;
    };

    // read each machine's tunnel at its account region's relay
    expect([await tunnel(european, "eu"), await tunnel(american, "us")]).toEqual([
        "https://relay-eu.machine.test",
        "https://relay-us.machine.test",
    ]);
});
