import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { user } from "./user.ts";
import { OWNER_EMAIL, STRANGER_EMAIL, TestAccount } from "../test/index.ts";

test("find another person on a replica of the universe", async () => {
    // sign the owner and another person up
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const other = await fixture.signIn(STRANGER_EMAIL);

    // follow both people by id on the owner's replica, in every phase, as a page's lookup does
    const replica = await fixture.served.replicate(
        { user },
        { scope: Scope.universe.id, caller: owner.subject },
    );
    const people = replica.user
        .findMany({
            deleted: "include",
            where: {
                id: {
                    in: [owner.subject.id, other.subject.id].map((id) =>
                        schema.identifier("user").parse(id),
                    ),
                },
            },
        })
        .subscribe();
    await people.ready;

    // find both, as every person lists every user
    expect((await people.read()).map((row) => row.id).toSorted()).toEqual(
        [owner.subject.id, other.subject.id].toSorted(),
    );
    await people.close();
});
