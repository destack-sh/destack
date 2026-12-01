import { AccessContext, Caller } from "@destack/access";
import { space } from "@destack/account/object";
import { Transaction } from "@destack/db/database";
import { expect, refusal, test } from "@destack/test";
import type { Subject } from "@destack/sync";
import { ids, TestSpace } from "../src/test/index.ts";

test("grant a space's person and the space itself the owner role's permissions", async () => {
    // serve a space its person created, with the person and the space itself as owners, and sign a stranger up
    const fixture = await TestSpace.open();
    await fixture.serve();
    const stranger = await fixture.universe.signIn("stranger@example.test");
    const spaceObject = space.reference(ids.account, ids.space);
    const decide = async (subject: Subject, name: "update" | "replicate") => {
        const caller = AccessContext.of(Caller.of(subject), fixture.machine.clock.now());
        const authorization = await (
            await fixture.store()
        ).authorize(Transaction.reading(fixture.database), ids.space, caller);

        return refusal(authorization.require(space.permission(name), spaceObject));
    };

    // grant both owners an owner's permission, and refuse them the reserved one and a stranger both
    expect({
        person: await decide(fixture.owner.subject, "update"),
        space: await decide((await fixture.space).principal, "update"),
        reserved: await decide(fixture.owner.subject, "replicate"),
        stranger: await decide(stranger.subject, "update"),
    }).toEqual({
        person: "done",
        space: "done",
        reserved: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.replicate' is forbidden: user 'universe/user-01a0f4c2-c400-73d7-b546-6c45ec3e5a90' cannot replicate space 'account-01996ab0-0000-7000-8000-000000000001/space-01996ab0-0000-7000-8000-000000000002'",
        ],
        stranger: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.update' is forbidden: user 'universe/user-01a0f4c2-c400-780d-9412-ad7a794c2729' cannot update space 'account-01996ab0-0000-7000-8000-000000000001/space-01996ab0-0000-7000-8000-000000000002'",
        ],
    });
});
