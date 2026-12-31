import type { Package } from "@destack/object";
import { PackageMount, role, SpaceMount, TITLE_LINE } from "@destack/object";
import { principal, Caller, Contact, accessGrant, accessRelationship, Role } from "@destack/access";
import { user } from "@destack/account/object";
import { canonicalize, present, Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { installation } from "@destack/installation/object";
import {
    OWNER_EMAIL,
    TestComputer,
    TestDistribution,
    type TestComputerOptions,
} from "@destack/machine/computer/test";
import objectPackage from "@destack/object/package";
import { and, eq, inArray } from "@destack/db";
import * as accountObject from "@destack/account/object";
import type { Login } from "@destack/account/native";
import type { TestPerson } from "@destack/account/test";
import notificationPackage from "@destack/notification/package";
import { notice } from "@destack/notification/object";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectCollection } from "@destack/object/client";
import boardPackage from "@example/mention/package";
import { card } from "@example/mention/object";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

test("open an app of a space with a role on the space alone", async () => {
    // serve the board, and sign in a person for each role, and one without any
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const source = await openBoard(home, world.publisher);
    const people = {
        viewer: await world.universe.signIn("viewer@example.test"),
        commenter: await world.universe.signIn("commenter@example.test"),
        editor: await world.universe.signIn("editor@example.test"),
        custom: await world.universe.signIn("custom@example.test"),
    };
    const stranger = await world.universe.signIn(STRANGER_EMAIL);

    // give each their role on the space, one of them a role of its own that reads nothing
    const { machine } = source.computer;
    const [placed] = await accountObject.Placement.find(machine.directory.snapshot, [source.space]);
    const { scope: accountId } = present(placed, "the space's placement");
    const object = accountObject.space.reference(accountId, source.space);
    const client = world.owner.client(objectPackage);
    const helper = await client.role.create({ scope: accountId, name: "Helper" });
    const roles = {
        viewer: Role.VIEWER,
        commenter: Role.COMMENTER,
        editor: Role.EDITOR,
        custom: role.reference(accountId, helper.id),
    };
    const names = ["viewer", "commenter", "editor", "custom"] as const;
    for (const name of names) {
        const subject = principal.user.reference(Scope.universe.id, people[name].id);
        await client.relationship.create({ object, role: roles[name], subject });
    }

    // wait for the space to know them
    const { database } = await machine.space(source.space);
    const ids = names.map((name) => people[name].id);
    await source.computer.waitUntil(database, async () => {
        const known = await database
            .select({ id: accessRelationship.id })
            .from(accessRelationship)
            .where(inArray(accessRelationship.subjectId, ids));

        return known.length === names.length;
    });

    // open the board as each, and list the space's apps as the stranger
    const apps = (person: TestPerson) =>
        spaceClient(source, person, installationPackage).installation;
    const scope = source.space;
    const open = async (person: TestPerson) => {
        const listed = await apps(person).findMany({ scope, where: { name: "board" } });
        const { id } = present(listed[0], "the board");

        return await refusal(apps(person).open({ scope, id, path: "/", requested: [] }));
    };
    const opened = {
        viewer: await open(people.viewer),
        commenter: await open(people.commenter),
        editor: await open(people.editor),
        custom: await open(people.custom),
    };
    const hidden = await refusal(apps(stranger).findMany({ scope }));

    // expect each past the permission, at a package without a view, and the stranger refused
    const passed = ["NOT_FOUND", "VIEW_NOT_FOUND", "view at '/' of 'board' not found"];
    expect({ opened, hidden }).toEqual({
        opened: { viewer: passed, commenter: passed, editor: passed, custom: passed },
        hidden: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${scope}' not found`],
    });
});

/** The replicated types of a chain subscription's parameters, by scope. */
/** The email of the person the owner shares the board's account with. */
const STRANGER_EMAIL = "stranger@example.test";

/** A computer of the owner's serving a space, with the owner signed in on its device. */
interface Served {
    /** The computer. */
    readonly computer: TestComputer;
    /** The owner's login on the computer's device. */
    readonly login: Login["row"];
    /** The space the computer serves. */
    readonly space: Identifier<"space">;
}

test("project mentions across computers", async () => {
    // serve the owner's home on the cloud computer, its inbox installed with Home
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { publisher } = world;

    // serve the board's space on another computer behind the relay, shared with another person
    const relay = home.relay();
    const source = await openBoard(home, publisher, { relay: { kind: "url", url: relay.url } });
    const stranger = await grantStranger(world, source);

    // let that person mention the owner on a card the owner may read
    const recipient = principal.user.reference(Scope.universe.id, world.owner.id);
    const client = spaceClient(source, stranger, boardPackage);
    const objects = spaceClient(source, stranger, objectPackage);
    const spaceId = source.space;
    const created = await client.card.create({ spaceId, title: "Launch" });
    await objects.relationship.create({
        object: card.reference(spaceId, created.id),
        role: Role.VIEWER,
        subject: recipient,
    });
    await client.remark.create({
        spaceId,
        parent: card.reference(spaceId, created.id),
        body: [{ node: { type: "mention", value: recipient } }, { text: " a question for you" }],
    });

    // read the owner's mention notice
    const notifications = (await home.machine.space(world.owner.home)).database;
    const read = async () =>
        (await notifications.select().from(notice.table))
            .filter(
                (row) =>
                    row.recipientId === recipient.id &&
                    row.scope === spaceId &&
                    row.name === "mention",
            )
            .map((row) => [TITLE_LINE.plain(row.body), TITLE_LINE.plain(row.title), row.summary]);
    await home.waitUntil(notifications, async () => (await read()).length === 1);
    expect(await read()).toEqual([
        [
            "@owner@example.test a question for you",
            "stranger@example.test mentioned you",
            "1 mention",
        ],
    ]);

    // list it as its recipient in the home, as their inbox does
    const login = await home.signIn(OWNER_EMAIL);
    const { credential } = await home.device.session(login.id);
    const partition = { partition: world.owner.home };
    const token = await credential.token(notificationPackage.id, partition);
    const inbox = ObjectCollection.http(
        notificationPackage,
        {
            url: `${SpaceMount.url(home.endpoint, world.owner.home)}${PackageMount.path(notificationPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        home.device.environment,
    );
    const listed = await inbox.notice.findMany({ scope: world.owner.home });
    expect(listed.map((row) => TITLE_LINE.plain(row.title)).toSorted()).toEqual([
        "stranger@example.test mentioned you",
        "stranger@example.test shared this with you",
    ]);
});

test("tell a person of a space shared with them while they have a role on it", async () => {
    // serve the owner's home, and a space of another person's own on their computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const relay = home.relay();
    const stranger = await world.universe.signIn(STRANGER_EMAIL);
    const computer = await TestComputer.open({
        relay: { kind: "url", url: relay.url },
        world: home.world,
    });
    const login = await computer.signIn(STRANGER_EMAIL);
    await computer.enroll(login, stranger.account);
    const shared = await computer.space(login.id, stranger.account, "trip");

    // read the notices of a shared space in the owner's own home, and in the space itself
    const { database } = await home.machine.space(world.owner.home);
    const { database: source } = await computer.machine.space(shared);
    const read = async (from = database) =>
        (await from.select().from(notice.table))
            .filter((row) => row.name === "spaceShare")
            .map((row) => ({
                id: row.id,
                recipient: row.recipientId,
                title: TITLE_LINE.plain(row.title),
                host: row.hostType,
            }));

    // share the space with everyone in the owner's account, then with the owner's email address
    const { relationship } = stranger.client(objectPackage);
    const object = accountObject.space.reference(stranger.account, shared);
    const everyone = accountObject.account.reference(world.owner.id, world.owner.account);
    await relationship.create({
        object,
        role: Role.VIEWER,
        subject: { ...everyone, relation: "member" },
    });
    const granted = await relationship.create({
        object,
        role: Role.VIEWER,
        subject: Contact.subject(Contact.email(OWNER_EMAIL)),
    });
    await home.waitUntil(database, async () => (await read()).length === 1);
    const told = await read();
    const posted = await read(source);

    // give them another role, then end it
    const place = { scope: stranger.account, id: granted.id };
    await relationship.update({ ...place, role: Role.EDITOR });
    await computer.world.simulation.idle();
    const changed = await read();
    await relationship.delete(place);
    await home.waitUntil(database, async () => (await read()).length === 0);

    // expect one notice for them alone, the same one after the change
    expect({ told: told.map(({ id: _, ...row }) => row), posted, changed }).toEqual({
        told: [
            {
                recipient: world.owner.id,
                title: "stranger@example.test shared this space with you",
                host: "installation",
            },
        ],
        posted: told,
        changed: told,
    });
});

test("match a space's collaborators to its shares", async () => {
    // serve the board and sign a stranger in
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const source = await openBoard(home, world.publisher);
    const stranger = await world.universe.signIn(STRANGER_EMAIL);

    // read the space's collaborators
    const { database } = await source.computer.machine.space(source.space);
    const collaborators = async () =>
        await database
            .select({
                subjectId: accessRelationship.subjectId,
                expiresAt: accessRelationship.expiresAt,
            })
            .from(accessRelationship)
            .where(
                and(
                    eq(accessRelationship.objectId, source.space),
                    eq(accessRelationship.relation, "collaborator"),
                    eq(accessRelationship.subjectType, principal.user.name),
                ),
            );

    // share a card with the stranger, until a time or without an end
    const client = spaceClient(source, world.owner, boardPackage);
    const objects = spaceClient(source, world.owner, objectPackage);
    const spaceId = source.space;
    const share = async (title: string, expiresAt?: number) => {
        const created = await client.card.create({ spaceId, title });

        return await objects.relationship.create({
            object: card.reference(spaceId, created.id),
            role: Role.VIEWER,
            subject: principal.user.reference(Scope.universe.id, stranger.id),
            ...(expiresAt === undefined ? {} : { expiresAt }),
        });
    };
    const revoke = async ({ id }: { readonly id: string }) =>
        await objects.relationship.delete({ scope: spaceId, id });

    // wait until the space's collaborators end at some times, null for never
    const until = async (...ends: (number | null)[]) => {
        await source.computer.waitUntil(database, async () => {
            const found = (await collaborators()).map((row) => row.expiresAt);

            return canonicalize(found) === canonicalize(ends);
        });

        return await collaborators();
    };

    // share cards that end sooner, later and never, then revoke them from the last end
    const now = source.computer.clock.now();
    const [sooner, later] = [now + 3_600_000, now + 7_200_000];
    const first = await share("Launch", later);
    const alone = await until(later);
    const second = await share("Review", sooner);
    await source.computer.world.simulation.idle();
    const both = await collaborators();
    const third = await share("Retro");
    const endless = await until(null);
    await revoke(third);
    const ending = await until(later);
    await revoke(first);
    const shortened = await until(sooner);
    await revoke(second);
    const revoked = await until();

    // expect the latest end each time, and nobody without a share
    const subjectId = stranger.id;
    expect({ alone, both, endless, ending, shortened, revoked }).toEqual({
        alone: [{ subjectId, expiresAt: later }],
        both: [{ subjectId, expiresAt: later }],
        endless: [{ subjectId, expiresAt: null }],
        ending: [{ subjectId, expiresAt: later }],
        shortened: [{ subjectId, expiresAt: sooner }],
        revoked: [],
    });
});

test("follow the profile of each person who grants into a space", async () => {
    // serve the board's space on a computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const served = await openBoard(home, world.publisher);
    const { database } = await served.computer.machine.space(served.space);
    const [installed] = await database
        .select({ id: installation.table.id })
        .from(installation.table)
        .where(eq(installation.table.name, "board"));

    // grant the board to open the owner's user
    const delegate = principal.installation.reference(
        served.space,
        present(installed, "the board installation").id,
    );
    const granted = await world.owner.client(objectPackage).grant.create({
        scope: world.owner.id,
        delegate,
        permissions: [{ permission: user.permission("open") }],
    });

    // read the grant and the owner's user on the computer
    const read = async () => [
        await database
            .select({ id: accessGrant.id })
            .from(accessGrant)
            .where(eq(accessGrant.id, granted.id)),
        await database
            .select({ id: user.table.id })
            .from(user.table)
            .where(eq(user.table.id, world.owner.id)),
    ];

    // expect the computer to follow both
    await served.computer.waitUntil(database, async () =>
        (await read()).every((rows) => rows.length === 1),
    );
    expect(await read()).toEqual([[{ id: granted.id }], [{ id: world.owner.id }]]);
});

/** Serve a board's space of a shared account on a computer, with what the board requires. */
async function openBoard(
    home: TestComputer,
    account: Identifier<"account">,
    options: TestComputerOptions = {},
): Promise<Served> {
    // serve the board's space of the shared account on a computer enrolled in it
    const { world } = home;
    const computer = await TestComputer.open({ ...options, world });
    const login = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(login, account);
    const space = await computer.space(login.id, account, "board");

    // publish the board, then install it with what it requires
    const build = await TestDistribution.fixture("mention");
    await home.publish(TestDistribution.imageOf("mention"));
    const installed = await computer.install(login.id, space, build, "board");
    const served = { computer, login, space };
    const { database } = await computer.machine.space(space);
    await computer.waitUntil(database, async () => (await storePackage(served)) !== undefined);

    // wait until the board's sandboxed instance serves
    await computer.waitUntil(
        database,
        async () => (await stackObject.Instance.endpoints(database, installed.id)).length > 0,
    );

    return served;
}

/** Find the board package a computer's space store serves. */
async function storePackage(served: Served, wanted: Package = boardPackage) {
    const { instance } = await served.computer.machine.space(served.space);

    return instance.packages.find((handle) => handle.id === wanted.id);
}

/** Let another person own a space's account with the owner, waiting for the computer's replica. */
async function grantStranger(world: TestWorld, served: Served): Promise<TestPerson> {
    // grant the stranger the predefined owner role on the account as its owner
    const stranger = await world.universe.signIn(STRANGER_EMAIL);
    const { computer, space } = served;
    const [placed] = await accountObject.Placement.find(computer.machine.directory.snapshot, [
        space,
    ]);
    const accountId = schema
        .identifier("account")
        .parse(present(placed, "the space's placement").scope);
    await world.owner.client(objectPackage).relationship.create({
        object: accountObject.account.reference(world.owner.id, accountId),
        role: Role.OWNER,
        subject: principal.user.reference(Scope.universe.id, stranger.id),
    });

    // wait for the computer's replica of the grant
    const database = (await computer.machine.space(space)).database;
    await computer.waitUntil(
        database,
        async () =>
            (
                await database
                    .select({ id: accessRelationship.id })
                    .from(accessRelationship)
                    .where(
                        and(
                            eq(accessRelationship.objectId, accountId),
                            eq(accessRelationship.subjectId, stranger.id),
                        ),
                    )
            ).length === 1,
    );

    return stranger;
}

/** Call the board package in a computer's space store as a person. */
function spaceClient<Handle extends Package>(served: Served, person: TestPerson, handle: Handle) {
    const { computer, space } = served;
    const subject = principal.user.reference(Scope.universe.id, person.id);

    return ObjectCollection.http(
        handle,
        {
            url: `http://board.test${PackageMount.path(handle.id)}`,
            fetch: async (request) => {
                // find the store's package and hand it the call as the person
                const row = present(await storePackage(served, handle), "the package");
                const now = computer.clock.now();
                const authentication = {
                    caller: Caller.of(subject),
                    credential: {
                        kind: "session",
                        id: Identifier.create("session", computer.environment),
                        audience: handle.id,
                        scope: space,
                        verifiedAt: now,
                        expiresAt: now + 60_000,
                    },
                };
                const mounted = present(PackageMount.of(request), "the package's mount");
                const { instance } = await computer.machine.space(space);

                return instance.fetch(row, mounted.request, async () => authentication);
            },
        },
        computer.device.environment,
    );
}
