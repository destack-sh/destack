import { accessRelationship, Contact, Role } from "@destack/access";
import objectPackage from "@destack/object/package";
import { expect, test } from "@destack/test";
import { space } from "../object/index.ts";
import { OWNER_EMAIL, TestAccount } from "../test/index.ts";

/** One day, in milliseconds. */
const DAY = 86_400_000;

/** The address of a person who has an account. */
const MEMBER_EMAIL = "member@example.com";

/** The address of a person who signs up later. */
const GUEST_EMAIL = "guest@example.com";

test("relate people to what is shared with their address", async () => {
    // share a space with the address of a member, and of a guest without an account
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn(MEMBER_EMAIL);
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const object = space.reference(accountId, spaceId);
    for (const [email, role] of [
        [MEMBER_EMAIL, Role.EDITOR],
        [GUEST_EMAIL, Role.VIEWER],
    ] as const) {
        const subject = Contact.subject(Contact.email(email));
        await owner.client(objectPackage).relationship.create({ object, role, subject });
    }
    await accounts.simulation.idle();

    // read who the space is shared with, and by whom
    const shared = async () => {
        const rows = await accounts.database
            .snapshot()
            .read(accessRelationship)
            .findMany({ where: { object } });

        return rows
            .filter(({ subject }) => subject.type === "contact" || subject.type === "user")
            .filter(({ roleId }) => roleId !== null)
            .map(({ roleId, subject, createdBy }) => `${roleId} ${subject.id} ${createdBy?.id}`)
            .toSorted((one, other) => one.localeCompare(other));
    };
    const before = await shared();

    // sign up with the guest's address
    const guest = await accounts.signIn(GUEST_EMAIL);
    await accounts.simulation.idle();
    expect([before, await shared()]).toEqual([
        [
            `${Role.VIEWER.id} email:${GUEST_EMAIL} ${owner.id}`,
            `${Role.EDITOR.id} ${member.id} ${owner.id}`,
        ],
        [`${Role.VIEWER.id} ${guest.id} ${owner.id}`, `${Role.EDITOR.id} ${member.id} ${owner.id}`],
    ]);
});

test("keep a person's access when their address has it for a day", async () => {
    // share a space with a member for good
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn(MEMBER_EMAIL);
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const object = space.reference(accountId, spaceId);
    const { relationship } = owner.client(objectPackage);
    await relationship.create({ object, role: Role.EDITOR, subject: member.subject });

    // share it for a day with their address, and with one of a guest
    const expiresAt = accounts.simulation.clock.now() + DAY;
    for (const email of [MEMBER_EMAIL, GUEST_EMAIL]) {
        const subject = Contact.subject(Contact.email(email));
        await relationship.create({ object, role: Role.EDITOR, subject, expiresAt });
    }
    await accounts.simulation.idle();

    // sign up as the guest once the day is over
    await accounts.simulation.jump(expiresAt + 1);
    const guest = await accounts.signIn(GUEST_EMAIL);
    await accounts.simulation.idle();
    const rows = await accounts.database
        .snapshot()
        .read(accessRelationship)
        .findMany({ where: { object, roleId: Role.EDITOR.id } });
    const people = rows.filter(
        ({ subject }) => subject.id === member.id || subject.id === guest.id,
    );
    expect(people.map((row) => [row.subject.id, row.expiresAt])).toEqual([[member.id, null]]);
});

test("keep the end of a share as its role changes", async () => {
    // share a space with a member for a day, then change their role
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn(MEMBER_EMAIL);
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const { relationship } = owner.client(objectPackage);
    const expiresAt = accounts.simulation.clock.now() + DAY;
    const shared = await relationship.create({
        object: space.reference(accountId, spaceId),
        role: Role.VIEWER,
        subject: member.subject,
        expiresAt,
    });
    const place = { scope: accountId, id: shared.id };
    const changed = await relationship.update({ ...place, role: Role.EDITOR });
    expect(changed.expiresAt).toBe(expiresAt);
});
