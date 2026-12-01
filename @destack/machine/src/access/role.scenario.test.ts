import { accessRelationship, AccessContext, Caller } from "@destack/access";
import { type Identifier, nth, schema } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { TestSpace, ids } from "../test/index.ts";
import { space } from "@destack/account/object";
import { Transaction } from "@destack/db/database";
import type { Subject } from "@destack/sync";

/** A person the stack relates first. */
const carol = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000008");

/** A person the stack relates once it changes. */
const dave = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000009");

test("replace a changed relationship row", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();

    // declare a reader role bound to one user through the space's stack, as its owner applies it
    const apply = (user: Identifier<"user">) =>
        fixture.submit([], {
            roles: { reader: { description: "Reads installations", permissions: [] } },
            relationships: { readers: { role: "reader", subject: { id: user } } },
        });
    const bound = async () =>
        (await fixture.database.select().from(accessRelationship))
            .filter((row) => row.managerName === "readers")
            .map((row) => [row.id, row.subjectId]);

    // bind it to one user, apply it unchanged, then rebind it to another
    await apply(carol);
    const first = await bound();
    await apply(carol);
    const kept = await bound();
    await apply(dave);
    const replaced = await bound();

    // expect the same row while unchanged and a new one for the other user
    const [id, subject] = nth(replaced, 0);
    expect([kept, replaced.length, subject, id === nth(nth(first, 0), 0)]).toEqual([
        first,
        1,
        dave,
        false,
    ]);
});

test("grant the owner role", async () => {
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
            `permission 'space.replicate' is forbidden: user '${fixture.owner.subject.scope}/${fixture.owner.subject.id}' cannot replicate space '${ids.account}/${ids.space}'`,
        ],
        stranger: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'space.update' is forbidden: user '${stranger.subject.scope}/${stranger.subject.id}' cannot update space '${ids.account}/${ids.space}'`,
        ],
    });
});
