import { Scope, type Subject } from "@destack/sync";
import { expect, test, refusal } from "@destack/test";
import objectPackage from "@destack/object/package";
import accountPackage from "../package.ts";
import { Account, account, endpoint, space, placement } from "../object/index.ts";
import { OWNER_EMAIL, STRANGER_EMAIL, TestAccount, type TestPerson, ids } from "../test/index.ts";
import { accessRelationship, anyone, Role } from "@destack/access";
import { and, eq } from "@destack/db";
import { EVERY_SCOPE, Claim, type ClaimLookup, type ClaimOwner } from "@destack/object";
import { type Identifier, present } from "@destack/schema";

test("decide space membership", async () => {
    // create the owner's space and share it
    await using accounts = await TestAccount.open();
    const [owner, member, partner, stranger] = [
        await accounts.signIn(OWNER_EMAIL),
        await accounts.signIn("member@example.com"),
        await accounts.signIn("partner@example.com"),
        await accounts.signIn(STRANGER_EMAIL),
    ];
    const { accountId, spaceId } = await accounts.createSpace(owner);
    const on = { object: space.reference(accountId, spaceId) };
    const view = (subject: Subject) =>
        owner.client(objectPackage).relationship.create({ ...on, role: Role.VIEWER, subject });
    await view(member.subject);
    await owner.client(objectPackage).relationship.create({
        ...on,
        relation: "guest",
        subject: partner.subject,
    });

    // read and list the space as each person
    const reads = (person: TestPerson) =>
        refusal(person.client(accountPackage).space.get({ scope: accountId, id: spaceId }));
    const finds = async (person: TestPerson) =>
        (await person.client(accountPackage).space.findMany({ scope: accountId }))
            .map((item) => item.id)
            .toSorted();
    const decided = {
        read: [
            await reads(owner),
            await reads(member),
            await reads(partner),
            await reads(stranger),
        ],
        list: [await finds(partner), await finds(stranger)],
    };

    // let the stranger read it once the owner makes them a viewer too
    await view(stranger.subject);
    // let everyone find the account's home, which is open to guests, and the guest the space too
    const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${spaceId}' not found`];
    const home = Account.home(accountId);
    expect({ ...decided, later: await reads(stranger) }).toEqual({
        read: ["done", "done", hidden, hidden],
        list: [[home, spaceId].toSorted(), [home]],
        later: "done",
    });
});

test("show a space's members to whoever has a role on it", async () => {
    // share the owner's space with two viewers
    await using fixture = await TestAccount.open();
    const [owner, member, partner, stranger] = [
        await fixture.signIn(OWNER_EMAIL),
        await fixture.signIn("member@example.com"),
        await fixture.signIn("partner@example.com"),
        await fixture.signIn(STRANGER_EMAIL),
    ];
    const created = await create(fixture, owner, "work");
    const object = space.reference(owner.account, created.id);
    const { relationship } = owner.client(objectPackage);
    for (const { subject } of [member, partner]) {
        await relationship.create({ object, role: Role.VIEWER, subject });
    }

    // open the space to anyone
    await relationship.create({ object, role: Role.VIEWER, subject: anyone.reference("*", "*") });

    // list the people with a role as each person
    const people = [owner, member, partner, stranger].map(({ subject }) => subject.id);
    const seen = async (person: TestPerson) =>
        (await person.client(objectPackage).relationship.findMany({ scope: owner.account }))
            .filter((row) => row.object.id === created.id && row.roleId === Role.VIEWER.id)
            .map((row) => people.indexOf(row.subject.id))
            .filter((index) => index >= 0)
            .toSorted((left, right) => left - right);
    expect({
        owner: await seen(owner),
        member: await seen(member),
        stranger: await seen(stranger),
    }).toEqual({ owner: [1, 2], member: [1, 2], stranger: [] });
});

/** Create a space of a name in a person's personal account, on a machine when given. */
function create(
    fixture: TestAccount,
    person: TestPerson,
    name: string,
    machineId?: Identifier<"machine">,
) {
    return person.client(accountPackage).space.create({
        accountId: person.account,
        name,
        title: name,
        ...(machineId === undefined ? {} : { machine: machineId }),
    });
}

/** List the identifiers of the spaces a person can open. */
async function spacesOf(person: TestPerson): Promise<string[]> {
    const spaces = await person
        .client(accountPackage)
        .space.findMany({ scope: EVERY_SCOPE, permission: "read" });

    return spaces.map((each) => each.id).toSorted();
}

/** Order relationship tuples by their subject's identifier. */
function bySubject(left: readonly unknown[], right: readonly unknown[]): number {
    return String(left[3]).localeCompare(String(right[3]));
}

/** Read the placements of a person's personal account. */
function placements(fixture: TestAccount, person: TestPerson) {
    return fixture.database
        .select({
            space: placement.table.spaceId,
            scope: placement.table.scope,
            machine: placement.table.machineId,
            epoch: placement.table.epoch,
        })
        .from(placement.table)
        .where(eq(placement.table.scope, person.account))
        .orderBy(placement.table.spaceId);
}

/** Create a person's sandbox space on a machine. */
function createSandbox(person: TestPerson, machineId: Identifier<"machine">) {
    return person.client(accountPackage).space.create({
        accountId: person.account,
        name: "sandbox",
        title: "Sandbox",
        machine: machineId,
        role: "sandbox",
    });
}

test("number the sandbox of each computer of a person", async () => {
    // enroll two computers with alike names, and one of them again as a new machine
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const names = ["florians-macbook-pro", "florians-macbook-air", "florians-macbook-pro"];
    const created: string[] = [];
    for (const name of names) {
        const { machineId } = await fixture.enroll(person.account, person, { name });
        created.push((await createSandbox(person, machineId)).name);
    }

    // expect a space for each computer, and a refusal for a taken name a person picks
    expect({
        created,
        picked: await refusal(create(fixture, person, "sandbox")),
    }).toEqual({
        created: ["sandbox", "sandbox-2", "sandbox-3"],
        picked: ["CONFLICT", "NAME_EXISTS", "'name' already exists"],
    });
});

test("refuse a second sandbox on a machine", async () => {
    // create two at once on one machine
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const { machineId } = await fixture.enroll(person.account, person);
    const outcomes = await Promise.all([
        refusal(createSandbox(person, machineId)),
        refusal(createSandbox(person, machineId)),
    ]);

    // read the one that was created
    const rows = await fixture.database
        .select({ id: space.table.id, name: space.table.name })
        .from(space.table)
        .where(eq(space.table.role, "sandbox"));
    const [row] = rows;

    // expect one space and one refusal
    expect({
        names: rows.map((each) => each.name),
        outcomes: outcomes.toSorted((left, right) => String(left).localeCompare(String(right))),
    }).toEqual({
        names: ["sandbox"],
        outcomes: [["CONFLICT", "SPACE_EXISTS", `space '${row?.id}' already exists`], "done"],
    });

    // create it again once the first is deleted
    const elevated = await fixture.elevate(person);
    await elevated.client(accountPackage).space.delete({
        accountId: person.account,
        id: present(row, "the sandbox").id,
    });
    expect(await refusal(createSandbox(person, machineId))).toBe("done");
});

test("place a new space", async () => {
    // let a person create spaces in their personal account, with their machine enrolled in it
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const laptop = await fixture.enroll(person.account, person);

    // place one on the region's managed machine, one on the person's machine and one on the named managed machine, a millisecond apart so they order as created
    const cloud = await create(fixture, person, "work");
    await fixture.simulation.jump(fixture.clock.now() + 1);
    const local = await create(fixture, person, "notes", laptop.machineId);
    await fixture.simulation.jump(fixture.clock.now() + 1);
    const shared = await create(fixture, person, "shared", ids.machine);

    // store each placement beside the home's, and claim each name for its space
    const lookup: ClaimLookup = {
        resolve: async ({ index, keys }) => {
            // ask for each name's owner, keeping the claimed ones
            const owners = new Map<string, ClaimOwner>();
            for (const key of keys) {
                const owner = await person.client(accountPackage).claim.owner({ index, key });
                if (owner !== null) {
                    owners.set(key, owner);
                }
            }

            return owners;
        },
    };
    expect({
        placements: await placements(fixture, person),
        claimed: await Claim.lookup(space, lookup, "name", ["work"], person.account),
    }).toEqual({
        placements: [
            {
                space: Account.home(person.account),
                scope: person.account,
                machine: ids.machine,
                epoch: 1,
            },
            { space: cloud.id, scope: person.account, machine: ids.machine, epoch: 1 },
            { space: local.id, scope: person.account, machine: laptop.machineId, epoch: 1 },
            { space: shared.id, scope: person.account, machine: ids.machine, epoch: 1 },
        ],
        claimed: { scope: person.account, id: cloud.id, state: "active" },
    });
});

test("place a space once hosted", async () => {
    // take every account's tenancy of the region's shared machine away
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const pooled = and(
        eq(accessRelationship.objectId, ids.machine),
        eq(accessRelationship.relation, "tenant"),
    );
    const tenancies = await fixture.database.select().from(accessRelationship).where(pooled);
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(accessRelationship).where(pooled);
    });

    // create a space, which no machine takes
    const created = await create(fixture, person, "work");
    await fixture.simulation.idle();
    const unplaced = await placements(fixture, person);

    // host every account on the shared machine again, and let the controller place the space
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(accessRelationship).values(tenancies);
    });
    await fixture.simulation.idle();
    const home = {
        space: Account.home(person.account),
        scope: person.account,
        machine: ids.machine,
        epoch: 1,
    };
    expect({
        tenancies: tenancies.length,
        unplaced,
        placed: await placements(fixture, person),
    }).toEqual({
        tenancies: 1,
        unplaced: [home],
        placed: [
            home,
            { space: created.id, scope: person.account, machine: ids.machine, epoch: 1 },
        ],
    });
});

test("manage a personal account's spaces as its person", async () => {
    // let a person create a space, then remove every relationship naming them
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const created = await create(fixture, owner, "work");
    const removed = await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.subjectId, owner.id))
                .returning({ id: accessRelationship.id }),
    );

    // read and rename it as the person of the personal account
    const client = owner.client(accountPackage);
    const read = await refusal(client.space.get({ scope: owner.account, id: created.id }));
    const renamed = await refusal(
        client.space.rename({ accountId: owner.account, id: created.id, name: "notes" }),
    );
    expect({ removed: removed.length > 0, read, renamed }).toEqual({
        removed: true,
        read: "done",
        renamed: "done",
    });
});

test("refuse a local space off a self-hosted machine", async () => {
    // create a local space without naming its machine, which leaves it on the shared pool
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const client = owner.client(accountPackage);
    const refused = await refusal(
        client.space.create({
            accountId: owner.account,
            name: "local",
            title: "local",
            role: "local",
        }),
    );

    expect(refused).toEqual([
        "BAD_REQUEST",
        "MACHINE_INVALID",
        "role 'local' is invalid: must name the self-hosted machine the space stays on",
    ]);
});

test("refuse taken names", async () => {
    // let a person create a space, and enroll a machine of the owner's account
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const owner = await fixture.signIn(OWNER_EMAIL);
    const elsewhere = await fixture.enroll(ids.account, owner);
    const work = await create(fixture, person, "work");

    // refuse the taken name and the other account's machine
    expect({
        taken: await refusal(create(fixture, person, "work")),
        foreign: await refusal(create(fixture, person, "other", elsewhere.machineId)),
        placements: (await placements(fixture, person)).map((placed) => placed.space),
    }).toEqual({
        taken: ["CONFLICT", "NAME_EXISTS", "'name' already exists"],
        foreign: [
            "BAD_REQUEST",
            "MACHINE_INVALID",
            `machine '${elsewhere.machineId}' is invalid: not a standing machine of the space's account or one hosting it`,
        ],
        placements: [Account.home(person.account), work.id],
    });
});

test("rename a space", async () => {
    // let a person create two spaces in their personal account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const first = await create(fixture, owner, "first");
    const second = await create(fixture, owner, "second");
    const rename = async (id: string, name: string) => {
        const renamed = owner.client(accountPackage).space.rename({
            accountId: owner.account,
            id,
            name,
        });
        const settled = await refusal(renamed);

        return settled === "done" ? (await renamed).name : settled;
    };

    // move the first space to a free address, refuse it to the second while taken, then release it
    const moved = await rename(first.id, "notes");
    const taken = await rename(second.id, "notes");
    const away = await rename(first.id, "personal");
    const released = await rename(second.id, "notes");

    // refuse malformed addresses
    const malformed = [
        await rename(second.id, "Notes"),
        await rename(second.id, "-notes"),
        await rename(second.id, "main--notes"),
    ];

    // refuse each by the address pattern
    const refused = [
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: name: labels are lowercase letters, digits and single inner hyphens",
    ];
    expect({ moved, taken, away, released, malformed }).toEqual({
        moved: "notes",
        taken: ["CONFLICT", "NAME_EXISTS", "'name' already exists"],
        away: "personal",
        released: "notes",
        malformed: [refused, refused, refused],
    });
});

test("list the spaces a person can open, their own and others'", async () => {
    // create the owner's work space and make the member its viewer
    await using fixture = await TestAccount.open();
    const [owner, member] = [
        await fixture.signIn(OWNER_EMAIL),
        await fixture.signIn("member@example.com"),
    ];
    const created = await create(fixture, owner, "work");
    await owner.client(objectPackage).relationship.create({
        object: space.reference(owner.account, created.id),
        role: Role.VIEWER,
        subject: member.subject,
    });

    // list each person's spaces
    expect({ owner: await spacesOf(owner), member: await spacesOf(member) }).toEqual({
        owner: [owner.home, created.id, Account.home(ids.other)].toSorted(),
        member: [created.id, member.home].toSorted(),
    });
});

test("follow the spaces a person can open as access changes", async () => {
    // create the owner's work space
    await using fixture = await TestAccount.open();
    const [owner, member] = [
        await fixture.signIn(OWNER_EMAIL),
        await fixture.signIn("member@example.com"),
    ];
    const created = await create(fixture, owner, "work");

    // follow the member's spaces on a replica
    const replica = await fixture.served.replicate(
        { space },
        { scope: Scope.universe.id, caller: member.subject },
    );
    const watching = new AbortController();
    const watched = replica.space
        .findMany({ scope: EVERY_SCOPE, permission: "read" })
        .watch(watching.signal);
    const spaces = watched[Symbol.asyncIterator]();
    const next = async (): Promise<string[]> => {
        const read = await spaces.next();
        if (read.done === true) {
            throw new TypeError("the spaces watch ended");
        }

        return read.value.map((row) => row.id).toSorted();
    };

    // share the work space with the member, then revoke it
    const before = await next();
    const shared = await owner.client(objectPackage).relationship.create({
        object: space.reference(owner.account, created.id),
        role: Role.VIEWER,
        subject: member.subject,
    });
    const granted = await next();
    await owner.client(objectPackage).relationship.delete({ scope: owner.account, id: shared.id });
    const revoked = await next();
    watching.abort();

    // see the work space arrive and leave
    expect({ before, granted, revoked }).toEqual({
        before: [member.home],
        granted: [created.id, member.home].toSorted(),
        revoked: [member.home],
    });
});

test("read a person's spaces and accounts once both are ready", async () => {
    // create the owner's work space
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const created = await create(fixture, owner, "work");

    // read the spaces and their accounts on one replica, as a shell does
    const replica = await fixture.served.replicate(
        { space, account },
        { scope: Scope.universe.id, caller: owner.subject },
    );
    const spaces = replica.space.findMany({ scope: EVERY_SCOPE, permission: "read" }).subscribe();
    const accounts = replica.account
        .findMany({ scope: EVERY_SCOPE, permission: "read" })
        .subscribe();
    await Promise.all([spaces.ready, accounts.ready]);

    // have the owner's accounts and their spaces once ready
    expect({
        spaces: (await spaces.read()).map((row) => row.id).toSorted(),
        accounts: (await accounts.read()).map((row) => row.id).toSorted(),
    }).toEqual({
        spaces: [created.id, owner.home, Account.home(ids.other)].toSorted(),
        accounts: [owner.account, ids.other].toSorted(),
    });
    await Promise.all([spaces.close(), accounts.close()]);
});

test("read a person's spaces once declared on a replica of accounts", async () => {
    // create the owner's work space
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const created = await create(fixture, owner, "work");

    // follow the accounts on a replica, then declare the spaces and read them
    const replica = await fixture.served.replicate(
        { account },
        { scope: Scope.universe.id, caller: owner.subject },
    );
    const accounts = replica.account.findMany({ scope: EVERY_SCOPE }).subscribe();
    await accounts.ready;
    await replica.$declare([space.typeReference]);
    const spaces = replica
        .$collection(space)
        .findMany({ scope: EVERY_SCOPE, permission: "read" })
        .subscribe();
    await spaces.ready;

    // have the owner's spaces once ready
    expect((await spaces.read()).map((row) => row.id).toSorted()).toEqual(
        [created.id, owner.home, Account.home(ids.other)].toSorted(),
    );
    await Promise.all([spaces.close(), accounts.close()]);
});

test("locate a space for its members, refusing a stranger", async () => {
    // create the owner's space and make the member its viewer
    await using fixture = await TestAccount.open();
    const [owner, member, stranger] = [
        await fixture.signIn(OWNER_EMAIL),
        await fixture.signIn("member@example.com"),
        await fixture.signIn(STRANGER_EMAIL),
    ];
    const created = await create(fixture, owner, "work");
    await owner.client(objectPackage).relationship.create({
        object: space.reference(owner.account, created.id),
        role: Role.VIEWER,
        subject: member.subject,
    });

    // read the endpoint the space's machine published
    const published = present(
        await fixture.database
            .snapshot()
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: ids.machine } } }),
        "the endpoint of the region's machine",
    );

    // locate it as each person
    const locate = (person: TestPerson) =>
        person.client(accountPackage).space.locate({ accountId: owner.account, id: created.id });
    const located = {
        placement: { space: created.id, scope: owner.account, machine: ids.machine, epoch: 1 },
        status: "starting",
        url: published.url,
    };
    expect({
        owner: await locate(owner),
        member: await locate(member),
        stranger: await refusal(locate(stranger)),
    }).toEqual({
        owner: located,
        member: located,
        stranger: ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${created.id}' not found`],
    });
});

test("create a self-owned space", async () => {
    // let a person create a space in their account at a clock standing still
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const created = await create(fixture, owner, "work");

    // store the row, its placement, its owner binding to itself and its machine and home at the universe
    const snapshot = fixture.database.snapshot();
    const now = fixture.clock.now();
    expect({
        row: await fixture.database
            .select({ id: space.table.id, scope: space.table.scope, name: space.table.name })
            .from(space.table)
            .where(eq(space.table.id, created.id)),
        placed: await fixture.database
            .select({
                spaceId: placement.table.spaceId,
                scope: placement.table.scope,
                machineId: placement.table.machineId,
                epoch: placement.table.epoch,
                targetId: placement.table.targetId,
                transferId: placement.table.transferId,
                createdAt: placement.table.createdAt,
                updatedAt: placement.table.updatedAt,
            })
            .from(placement.table)
            .where(eq(placement.table.spaceId, created.id)),
        tuples: (
            await snapshot
                .read(accessRelationship)
                .findMany({ where: { object: { id: created.id } } })
        )
            .map((row) => [row.scope, row.roleId, row.subject.type, row.subject.id])
            .toSorted(bySubject),
    }).toEqual({
        row: [{ id: created.id, scope: owner.account, name: "work" }],
        placed: [
            {
                spaceId: created.id,
                scope: owner.account,
                machineId: ids.machine,
                epoch: 1,
                targetId: null,
                transferId: null,
                createdAt: now,
                updatedAt: now,
            },
        ],
        tuples: [
            [owner.account, Role.OWNER.id, "space", created.id],
            [owner.account, Role.VIEWER.id, "account", owner.account],
            [owner.account, null, "space", Account.home(owner.account)],
            [owner.account, null, "machine", ids.machine],
        ].toSorted(bySubject),
    });
});
