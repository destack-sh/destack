import { accessRelationship, anyone, Contact, type GrantPermission, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { EVERY_SCOPE } from "@destack/object";
import objectPackage from "@destack/object/package";
import { expect, test } from "@destack/test";
import { Credential } from "../credential/credential.ts";
import { PERSONAL_ACCESS_TOKEN_TYPE } from "../oauth/index.ts";
import { ADDRESSEE, COLLABORATOR, space } from "../object/index.ts";
import accountPackage from "../package.ts";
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

test("show the addressee of a space to the address's person alone", async () => {
    // relate the address of a member and of a guest without an account to a space
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn(MEMBER_EMAIL);
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const object = space.reference(accountId, spaceId);
    const access = new TestAccess(accounts.database, accounts.environment);
    for (const email of [MEMBER_EMAIL, GUEST_EMAIL]) {
        const subject = Contact.subject(Contact.email(email));
        await access.replicateRelationship(object, ADDRESSEE, subject);
    }

    // make another person an editor of the space
    const editor = await accounts.signIn("editor@example.com");
    const { relationship } = owner.client(objectPackage);
    await relationship.create({ object, role: Role.EDITOR, subject: editor.subject });
    const stored = async () =>
        await accounts.database
            .snapshot()
            .read(accessRelationship)
            .findMany({ where: { object, relation: ADDRESSEE }, orderBy: { id: "asc" } });
    const before = await stored();

    // sign up with the guest's address
    const guest = await accounts.signIn(GUEST_EMAIL);
    await accounts.simulation.idle();

    // list the addresses and the space as each person
    const seen = async (person: typeof owner) => {
        const where = { relation: ADDRESSEE };
        const rows = await person
            .client(objectPackage)
            .relationship.findMany({ scope: EVERY_SCOPE, where });

        return rows.map((row) => row.subject.id);
    };
    const found = {
        owner: await seen(owner),
        editor: await seen(editor),
        member: await seen(member),
        guest: await seen(guest),
    };

    // expect each address to its person alone, and the same rows as before
    expect({ found, stored: await stored() }).toEqual({
        found: {
            owner: [],
            editor: [],
            member: [`email:${MEMBER_EMAIL}`],
            guest: [`email:${GUEST_EMAIL}`],
        },
        stored: before,
    });
});

test("list the spaces shared with a person by relation", async () => {
    // relate a member to three spaces of an owner: by address, by visit and as everybody
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn(MEMBER_EMAIL);
    const access = new TestAccess(accounts.database, accounts.environment);
    const related = [
        [ADDRESSEE, Contact.subject(Contact.email(MEMBER_EMAIL))],
        [COLLABORATOR, member.subject],
        ["guest", anyone.reference("*", "*")],
    ] as const;
    const spaces: string[] = [];
    for (const [relation, subject] of related) {
        const { accountId, spaceId } = await accounts.createSpace(owner);
        await access.replicateRelationship(space.reference(accountId, spaceId), relation, subject);
        spaces.push(spaceId);
    }
    await accounts.simulation.idle();

    // list them by each permission, as the member and as the owner
    const list = async (person: typeof owner, permission: "accept" | "visit") => {
        const rows = await person
            .client(accountPackage)
            .space.findMany({ scope: EVERY_SCOPE, permission });

        return rows.map(({ id }) => id);
    };
    const found = {
        member: [await list(member, "accept"), await list(member, "visit")],
        owner: [await list(owner, "accept"), await list(owner, "visit")],
    };
    expect(found).toEqual({
        member: [spaces.slice(0, 1), spaces.slice(1, 2)],
        owner: [[], []],
    });
});

test("list a visited space through a grant of its permission alone", async () => {
    // relate a member to a space of an owner
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.elevate(await accounts.signIn(MEMBER_EMAIL));
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const access = new TestAccess(accounts.database, accounts.environment);
    await access.replicateRelationship(
        space.reference(accountId, spaceId),
        COLLABORATOR,
        member.subject,
    );

    // list it by a token with everything in the member's own scope, then with one permission more
    const expiresAt = accounts.simulation.clock.now() + DAY;
    const list = async (name: string, permissions: readonly GrantPermission[]) => {
        const { secret, digest } = await Credential.create(
            "personal-access-token",
            accounts.environment,
        );
        await member.client(accountPackage).client.issue({
            scope: member.id,
            name,
            digest,
            permissions: [...permissions],
            expiresAt,
        });
        const { accessToken } = await accounts.issuer.exchange(
            { token: secret, type: PERSONAL_ACCESS_TOKEN_TYPE },
            accountPackage.id,
            {},
        );
        const rows = await accounts.issuer
            .accounts(accessToken)
            .space.findMany({ scope: EVERY_SCOPE, permission: "visit" });

        return rows.map(({ id }) => id);
    };
    const own: GrantPermission = { permission: "*", scope: member.id };
    const found = {
        own: await list("own", [own]),
        read: await list("read", [own, { permission: space.permission("read"), scope: accountId }]),
        accept: await list("accept", [
            own,
            { permission: space.permission("accept"), scope: accountId },
        ]),
        visit: await list("visit", [
            own,
            { permission: space.permission("visit"), scope: accountId },
        ]),
    };
    expect(found).toEqual({ own: [], read: [], accept: [], visit: [spaceId] });
});
