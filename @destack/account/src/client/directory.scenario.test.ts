import { testSimulation } from "@destack/object/test";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import accountPackage from "../package.ts";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { MachineOrigin, SpaceAddress } from "../address/index.ts";
import { Directory } from "./index.ts";
import { Account, endpoint, placement } from "../object/index.ts";
import { DOMAINS, TestAccount, UNIVERSE, ids, STRANGER_EMAIL, OWNER_EMAIL } from "../test/index.ts";
import { claimNames, place } from "../test/fixture.ts";
import { EVERY_SCOPE, Claimant, tablesOf } from "@destack/object";

/** The origin of the region's relay serving the machine's tunnel. */
const RELAY_ORIGIN = "https://relay-eu.machine.test";

/** How long the machine's tunnel stands before its token lapses: one minute. */
const TUNNEL_MILLISECONDS = 60_000;

/** The spaces the stress test places, enough to tell reads per space from reads per call. */
const STRESS_SPACES = 20;

/** The time the stress test writes and locates its spaces at, in UTC epoch milliseconds. */
const NOW = 1_767_225_600_000;

/** List the placements of an account a caller reads, as where each space runs. */
async function placements(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    accountId: string,
): Promise<unknown[]> {
    const items = await client.placement.findMany({ scope: accountId });

    return items.map(({ space, scope, machine, epoch }) => ({
        space: space.id,
        scope,
        machine: machine.id,
        epoch,
    }));
}

/** Read a space's address as a caller, if they can see it. */
async function addressOf(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    space: { readonly scope: Identifier<"account">; readonly id: Identifier<"space"> },
): Promise<string | undefined> {
    // read the space in its account
    const row = await client.space.findFirst({ scope: space.scope, where: { id: space.id } });
    if (row === undefined) {
        return undefined;
    }

    // read its account's handle
    const owner = await client.account.findFirst({ scope: EVERY_SCOPE, where: { id: row.scope } });

    return SpaceAddress.of({ space: row.name, handle: present(owner, "the account").handle });
}

/** Serve the owner's account with a place called notes on a machine its relay publishes. */
async function openNotes() {
    // claim the place's name as the place itself
    const fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, handle, spaceId, machine: computer } = await fixture.createSpace(owner);
    const row = { id: spaceId, scope: accountId, name: "notes" };
    const object = { objectId: spaceId, owner: accountId };
    const claimant = await Claimant.of(place, object, row, fixture.database.snapshot());
    await fixture.startIdentity(spaceId, computer);
    await claimNames(fixture.as(spaceId), fixture.database, claimant, fixture.environment);

    // publish the tunnel
    await computer.client(accountPackage).machine.relay({
        accountId: accountId,
        id: computer.subject.id,
        url: RELAY_ORIGIN,
        lapsesAt: fixture.clock.now() + TUNNEL_MILLISECONDS,
    });

    // address the machine at its origin
    const address = MachineOrigin.format(
        schema.identifier("machine").parse(computer.subject.id),
        DOMAINS.machine,
    );

    return {
        fixture,
        owner,
        accountId,
        handle,
        spaceId,
        machine: computer,
        url: UNIVERSE.url(address),
    };
}

test("resolve a place's address", async () => {
    // store a place called notes on a machine its relay publishes
    const opened = await openNotes();
    await using fixture = opened.fixture;
    const { accountId, handle, spaceId, machine: computer, url } = opened;
    const resolver = new Directory(fixture.database.snapshot());

    // find the place and resolve its machine, and nothing at another name
    expect([
        await resolver.find(place, `@${handle}/notes`),
        await resolver.find(place, `@${handle}/other`),
        await resolver.resolve(place, `@${handle}/notes`, fixture.clock.now()),
        await refusal(resolver.resolve(place, `@${handle}/other`, fixture.clock.now())),
    ]).toEqual([
        { ...place.reference(accountId, spaceId), state: "active" },
        undefined,
        {
            id: spaceId,
            placement: { space: spaceId, scope: accountId, machine: computer.subject.id, epoch: 1 },
            status: "starting",
            url,
        },
        ["NOT_FOUND", "ADDRESS_NOT_FOUND", `address '@${handle}/other' not found`],
    ]);
});

test("refuse a place whose machine is off", async () => {
    // locate notes once its machine's tunnel lapsed
    const opened = await openNotes();
    await using fixture = opened.fixture;
    const resolver = new Directory(fixture.database.snapshot());
    const lapsed = fixture.clock.now() + TUNNEL_MILLISECONDS;

    const name = `machine-${opened.machine.subject.id.slice(-12)}`;
    expect(await refusal(resolver.locate(opened.spaceId, lapsed))).toEqual([
        "SERVICE_UNAVAILABLE",
        "MACHINE_UNAVAILABLE",
        `machine '${name}' is unavailable: it is off or offline`,
    ]);
});

test("refuse a publisher closed while it locates", async () => {
    // place notes, then close a publisher of it before it locates the space
    const opened = await openNotes();
    await using fixture = opened.fixture;
    const directory = new Directory(fixture.database.snapshot());
    const publisher = directory.publisher(
        opened.spaceId,
        async (request) => request,
        fixture.environment,
    );
    const described = publisher.describe(opened.spaceId);
    publisher[Symbol.dispose]();

    // refuse to connect, leaving no connection open
    await expect(described).rejects.toThrow(new Error("the publisher closed"));
});

test("list placements to readers", async () => {
    // store a space of an account, and an outsider with a machine of their own account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId, machine: computer } = await fixture.createSpace(owner);
    const outsider = await fixture.signIn(STRANGER_EMAIL);
    const foreign = fixture.as(await fixture.enroll(Account.personal(ids.stranger), outsider));
    const unknown = schema
        .identifier("account")
        .parse("account-01996ab0-0000-7000-8000-000000000009");

    // list the account's home, placed with the account on the region's managed machine, beside the space,
    //  to every machine, which addresses any account's spaces
    const home = {
        space: Account.home(accountId),
        scope: accountId,
        machine: ids.machine,
        epoch: 1,
    };
    const placed = { space: spaceId, scope: accountId, machine: computer.subject.id, epoch: 1 };
    expect([
        await placements(owner.client(accountPackage), accountId),
        await placements(computer.client(accountPackage), accountId),
        await placements(outsider.client(accountPackage), accountId),
        await placements(foreign.client(accountPackage), accountId),
        await refusal(placements(owner.client(accountPackage), unknown)),
    ]).toEqual([
        [home, placed],
        [home, placed],
        [],
        [home, placed],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${unknown}' not found`],
    ]);
});

test("find a place's account", async () => {
    // claim the place's names, its identifier among them
    const opened = await openNotes();
    await using fixture = opened.fixture;

    // find its account by the identifier, and none for a new identifier
    const directory = new Directory(fixture.database.snapshot());
    expect([
        await directory.owner(place, opened.spaceId),
        await directory.owner(place, Identifier.create("space", fixture.environment)),
    ]).toEqual([opened.accountId, undefined]);
});

test("hide deleted accounts", async () => {
    // delete the account of a named place as its owner stepped up
    const opened = await openNotes();
    await using fixture = opened.fixture;
    const { accountId, handle } = opened;
    const owner = await fixture.elevate(opened.owner);
    await owner.client(accountPackage).account.delete({
        id: accountId,
        scope: owner.id,
    });

    // find neither the account nor its place
    const resolver = new Directory(fixture.database.snapshot());
    expect([
        await resolver.account(handle),
        await resolver.find(place, `@${handle}/notes`),
    ]).toEqual([undefined, undefined]);
});

test("read a space's address", async () => {
    // create a space in a person's and an organization's account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const personal = await fixture.createAccount(owner);
    const notes = await owner.client(accountPackage).space.create({
        accountId: personal.id,
        name: "notes",
        title: "notes",
    });
    const founder = await fixture.signIn("founder@example.com");
    const organization = await founder.client(accountPackage).organization.create({
        name: "Example",
        handle: "initech",
        regionId: "eu",
    });
    const board = await founder.client(accountPackage).space.create({
        accountId: organization.payer,
        name: "board",
        title: "board",
    });

    // add a member to the organization
    const member = await fixture.signIn("member@example.com");
    await fixture.join(founder, member, organization.id, "member");

    // read each address as the owner and the member
    const outsider = await fixture.signIn(STRANGER_EMAIL);
    expect([
        await addressOf(owner.client(accountPackage), notes),
        await addressOf(member.client(accountPackage), board),
        await addressOf(outsider.client(accountPackage), notes),
        await addressOf(outsider.client(accountPackage), board),
    ]).toEqual([`@${personal.handle}/notes`, "@initech/board", undefined, undefined]);
});

test("address a person, an account and a space", async () => {
    // place a space in an account its owner creates
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, handle, spaceId } = await fixture.createSpace(owner);
    const { objects } = accountPackage;
    const directory = new Directory(fixture.database.snapshot());
    const personal = present(await directory.handle(Account.personal(owner.id)), "their handle");
    const placed = present(await directory.origin(spaceId), "the space's origin");

    // address each by its handle, and nobody by an unknown identifier
    const universe = Scope.universe.id;
    expect([
        await directory.address(objects.user.reference(universe, owner.id)),
        await directory.address(objects.account.reference(universe, accountId)),
        await directory.address(objects.space.reference(accountId, spaceId)),
        await directory.address(
            objects.user.reference(universe, Identifier.create("user", fixture.environment)),
        ),
        await directory.address(endpoint.reference(universe, "endpoint-1")),
    ]).toEqual([`@${personal}`, `@${handle}`, `@${handle}/${placed.space}`, undefined, undefined]);

    // find the person of their handle alone, not an organization's or an unknown one
    await owner.client(accountPackage).organization.create({
        name: "Example",
        handle: "initech",
        regionId: "eu",
    });
    expect([
        await directory.person(personal),
        await directory.person("initech"),
        await directory.person("nobody"),
    ]).toEqual([objects.user.reference(universe, owner.id), undefined, undefined]);
});

test("locate many spaces at once", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // open a database of placements and endpoints
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "directory",
            ...tablesOf({
                packages: [{ objects: { placement, endpoint }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;

    // publish a machine's endpoint at its URL
    await database.transaction(
        async (transaction) =>
            await transaction.insert(endpoint.table).values({
                id: Identifier.derive("endpoint", Identifier.uuid(ids.machine)),
                scope: ids.account,
                parentId: ids.machine,
                url: "https://machine.test/",
                relay: null,
                createdAt: NOW,
                updatedAt: NOW,
            }),
    );

    // place many spaces on the machine
    const spaces = Array.from({ length: STRESS_SPACES }, () => Identifier.create("space", world));
    const placed = spaces.map((id) => ({
        space: id,
        scope: ids.account,
        machine: ids.machine,
        epoch: 1,
    }));
    await database.transaction(
        async (transaction) =>
            await transaction.insert(placement.table).values(
                placed.map(({ space: spaceId, machine: machineId, ...rest }) => ({
                    ...rest,
                    id: Identifier.create("placement", world),
                    spaceId,
                    machineScope: Scope.universe.id,
                    machineId,
                    schedule: {
                        kind: "stay",
                        condition: {
                            status: "true",
                            reason: "Automatic",
                            message: "placed by the test",
                        },
                    } as const,
                    createdAt: NOW,
                    updatedAt: NOW,
                })),
            ),
    );

    // hear commits as a serving store does, then locate some spaces, counting the statements
    await database.log.listening();
    const locate = async (located: readonly Identifier<"space">[]) => {
        const before = await Recording.read(simulation.telemetry);
        const directory = new Directory(database.snapshot());
        const found = await Promise.all(located.map((id) => directory.locate(id, NOW)));
        const counted = (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database));

        return { found, counted };
    };
    const one = await locate(spaces.slice(0, 1));
    const many = await locate(spaces);

    // locate many spaces for as many statements as one each
    expect({ statements: many.counted, located: many.found }).toEqual({
        statements: STRESS_SPACES * one.counted,
        located: placed.map((row) => ({
            placement: row,
            status: "starting",
            url: "https://machine.test/",
        })),
    });
});
