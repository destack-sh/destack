import type { SignInCredential } from "@destack/access/token";
import { eq } from "@destack/db";
import type { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import { SpaceSession } from "../object/space-session.ts";
import { user } from "../object/user.ts";
import accountPackage from "../package.ts";
import { TestAccount, type TestPerson } from "../test/index.ts";

/** Open a person's session at a space. */
function open(
    { store, database }: TestAccount,
    person: TestPerson,
    space: Identifier<"space">,
    credential: SignInCredential = person.clientId,
): Promise<void> {
    return SpaceSession.open(store, database.snapshot(), { user: person.id, space, credential });
}

/** List the email addresses of a person's open sessions at a space, as a space. */
async function listed(
    fixture: TestAccount,
    person: TestPerson,
    space: string,
): Promise<(string | null)[]> {
    const rows = await fixture
        .as(space)
        .client(accountPackage)
        .spaceSession.findMany({ scope: person.id, where: { revokedAt: { isNull: true } } });

    return rows.map((row) => row.email);
}

test("show a space its people's sessions until their end", async () => {
    // start the homes of two people
    await using fixture = await TestAccount.open();
    const ada = await fixture.signIn("ada@example.com");
    const grace = await fixture.signIn("grace@example.com");
    for (const person of [ada, grace]) {
        const { spaceId, machine } = await fixture.personalHome(person);
        await fixture.startIdentity(spaceId, machine);
    }

    // open one twice as its person, and once as the other
    await open(fixture, ada, ada.home);
    await open(fixture, ada, ada.home);
    await open(fixture, grace, ada.home);
    const opened = await listed(fixture, ada, ada.home);
    const elsewhere = await listed(fixture, ada, grace.home);

    // change the person's email address
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(user.table)
                .set({ email: "lovelace@example.com" })
                .where(eq(user.table.id, ada.id)),
    );
    await fixture.simulation.idle();
    const renewed = await listed(fixture, ada, ada.home);

    // revoke the client
    await ada.client(accountPackage).client.revoke({ scope: ada.id, id: ada.clientId });
    expect({
        opened,
        elsewhere,
        renewed,
        revoked: await listed(fixture, ada, ada.home),
        other: await listed(fixture, grace, ada.home),
    }).toEqual({
        opened: ["ada@example.com"],
        elsewhere: [],
        renewed: ["lovelace@example.com"],
        revoked: [],
        other: ["grace@example.com"],
    });
});
