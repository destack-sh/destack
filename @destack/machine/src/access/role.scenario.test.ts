import { AccessContext, Caller } from "@destack/access";
import { expect, test, refusal } from "@destack/test";
import { TestSpace, ids } from "../test/index.ts";
import { space } from "@destack/account/object";
import { Transaction } from "@destack/db/database";
import type { Subject } from "@destack/sync";

test("grant owners", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();

    // decide permissions on the space, with the person and the space itself as owners, and a stranger signed up
    const stranger = await fixture.universe.signIn("stranger@example.test");
    const spaceObject = space.reference(ids.account, ids.space);
    const decide = async (subjectOf: Subject, name: "manage" | "replicate") => {
        const caller = AccessContext.of(Caller.of(subjectOf), fixture.machine.clock.now());
        const authorization = await (
            await fixture.store()
        ).authorize(Transaction.reading(fixture.database), ids.space, caller);

        return refusal(authorization.require(space.permission(name), spaceObject));
    };

    expect({
        // grant both owners an owner's permission, and refuse them the reserved one and a stranger both
        person: await decide(fixture.owner.subject, "manage"),
        space: await decide((await fixture.space).principal, "manage"),
        reserved: await decide(fixture.owner.subject, "replicate"),
        stranger: await decide(stranger.subject, "manage"),
    }).toEqual({
        person: "done",
        space: "done",
        reserved: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'space.replicate' is forbidden: user '${fixture.owner.subject.scope}/${fixture.owner.subject.id}' cannot replicate space '${ids.account}/${ids.space}'`,
        ],
        stranger: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'space.manage' is forbidden: user '${stranger.subject.scope}/${stranger.subject.id}' cannot manage space '${ids.account}/${ids.space}'`,
        ],
    });
});
