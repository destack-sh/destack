import { worldTelemetry } from "../test/world.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import type { Simulation } from "@destack/environment/simulation";
import { testSimulation, testIdentity, testEvents, TestObjectStore } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { type Page, Scope } from "@destack/sync";
import { present, schema, Identifier } from "@destack/schema";
import { defineDatabase, Expression } from "@destack/db";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { intersection, principal, relation, through, union } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import * as sqlite from "@destack/db/sqlite/host";
import { subjectContext, testCallKey } from "@destack/object/test";
import {
    type ObjectOf,
    defineObject,
    field,
    ObjectDescription,
    type CallableName,
    type ObjectType,
    tablesOf,
    nested,
    shareable,
} from "../index.ts";
import { ConnectionClosure } from "./connection.ts";
import { defineServer, EphemeralStorage } from "./index.ts";
import { Subscription, type ObjectConnection } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { definePackage } from "@destack/object";
import { user } from "../../tests/fixture/schema.ts";
import { deviceDatabase, deviceWorker } from "../../tests/fixture/browser.ts";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { ChannelReplica } from "../client/browser.ts";
import { DeviceElection } from "../client/election.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { Environment, TaskGroup, WebSocketClosure } from "@destack/environment";
import objectPackage from "../package.ts";
import { relationship } from "../access/relationship.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "./store.ts";
import { testBuiltin, testLocal } from "../test/server.ts";

/** The space with the boards. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000009");

/** The fields and traits of a presence in every release. */
const presenceDefinition = {
    name: "presence",
    plural: "presences",
    title: t`${plural(argument("count"), { one: "presence", other: "presences" })}`,
    scope: space,
    storage: "ephemeral",
    fields: {
        member: field.reference(principal.user).caller(),
        activity: field.string(schema.string().min(1).max(64)),
        cursor: field.integer().optional(),
        profile: field.reference((): ObjectOf<{ identity: "profile" }> => profile).optional(),
    },
    constraints: {
        writer: { kind: "unique", on: ["parent", "writerId"] },
    },
    traits: [nested({ in: "any", add: "join" })],
} as const;

/** Who is on a board and where their cursor is. */
const presence = defineObject(
    {
        ...presenceDefinition,
        access: {
            permissions: {
                read: through("parent", "join"),
                write: intersection(relation("member"), through("parent", "join")),
            },
            reserved: ["write"],
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
        idle: method.updateMany({ fields: ["activity"], match: ["activity"] }),
    }),
);

/** Where a board's members point, served after presence. */
const cursor = defineObject(
    {
        name: "cursor",
        plural: "cursors",
        title: t`${plural(argument("count"), { one: "cursor", other: "cursors" })}`,
        scope: space,
        storage: "ephemeral",
        fields: {
            member: field.reference(principal.user).caller(),
            offset: field.integer(),
        },
        constraints: {
            writer: { kind: "unique", on: ["parent", "writerId"] },
        },
        access: {
            permissions: {
                read: through("parent", "join"),
                write: intersection(relation("member"), through("parent", "join")),
            },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "join" })],
    },
    (method) => ({ create: method.create() }),
);

/** Boards their owner shares with viewers, who are present on them. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        attachments: [presence.attach({ by: "read" })],
        access: {
            relations: { viewer: { subjects: [user] } },
            permissions: {
                read: union(relation("owner"), relation("viewer")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** The profiles of a board's members. */
const profile = defineObject(
    {
        name: "profile",
        plural: "profiles",
        title: t`${plural(argument("count"), { one: "profile", other: "profiles" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: { read: through("parent", "read"), manage: through("parent", "manage") },
        },
        traits: [nested({ in: board, add: "manage" })],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** Presence of a later release that its member alone reads. */
const closedPresence = defineObject(
    {
        ...presenceDefinition,
        access: {
            permissions: {
                read: relation("member"),
                write: intersection(relation("member"), through("parent", "join")),
            },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** The package serving the boards, profiles and presence. */
const boardsPackage = definePackage({
    ...testIdentity,
    objects: [presence, board, profile, relationship],
});

/** The package in the later release. */
const closedBoardsPackage = definePackage({
    ...testIdentity,
    objects: [closedPresence, board, profile, relationship],
});

test("refuse ephemeral creator relations", () => {
    expect(() =>
        ObjectDescription.of(
            defineObject(
                {
                    name: "marker",
                    plural: "markers",
                    title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
                    scope: space,
                    storage: "ephemeral",
                    fields: { note: field.string() },
                    access: {
                        relations: { author: { subjects: [user] } },
                        permissions: { write: relation("author") },
                    },
                },
                (method) => ({ create: method.create({ creator: "author" }) }),
            ),
        ),
    ).toThrow(
        new TypeError("ephemeral object 'marker' cannot relate its creation in method 'create'"),
    );
});

test("follow durable types beside presence", async () => {
    // follow every durable type of a space that also serves presence
    const { world, east } = await shareBoard();
    const { source } = east.store;
    const durable = source.relay(
        {
            ...source.durablePublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: {},
            }),
            revision: FOLLOWER_REVISION,
        },
        context(users.alice, world).context,
    );
    expect((await nextPage(durable)).complete).toBe(true);
    await durable.return(undefined);
});

test("refuse a writer's second presence", async () => {
    // be present on the board through the owner's client, once per board and writer
    const { world, east, parent } = await shareBoard();
    const alice = await openClient(world, east, users.alice);
    await alice.client.presence.findMany().subscribe().ready;
    const created = alice.client.presence.create({ parent, activity: "editing", cursor: 0 });
    const mine = await created.predicted;
    await created;
    expect([
        mine.writerId === alice.client.$writerId,
        await refusal(alice.client.presence.create({ parent, activity: "viewing" })),
    ]).toEqual([
        true,
        [
            "CONFLICT",
            "OBJECT_EXISTS",
            "'presence' with the same 'parent and writerId' already exists",
        ],
    ]);
});

test("show a cursor across instances", async () => {
    // show the owner's moving cursor to the viewer's client on the other instance
    const { simulation, alice, mine, seen } = await presentBoard();
    const shown = async () =>
        (await seen.read()).map((row) => [row.member?.id, row["activity"], row["cursor"]]);
    const first = await shown();
    await alice.client.presence.update({ id: mine.id, cursor: 12 });
    await until(simulation, seen, (rows) => rows[0]?.["cursor"] === 12);
    expect([first, await shown()]).toEqual([
        [[users.alice, "editing", 0]],
        [[users.alice, "editing", 12]],
    ]);
});

test("hide presence from a stranger", async () => {
    // be present on the board, which the viewer sees on the stranger's instance
    const { world, west, plans, parent } = await presentBoard();

    // find no board for a stranger's presence, and show the stranger nobody
    const carol = await openClient(world, west, users.carol);
    const stranger = carol.client.presence.findMany().subscribe();
    await stranger.ready;
    expect([
        await refusal(carol.client.presence.create({ parent, activity: "viewing" })),
        await stranger.read(),
    ]).toEqual([["NOT_FOUND", "OBJECT_NOT_FOUND", `board '${plans.id}' not found`], []]);
});

test("end presence after the linger", async () => {
    // stop the owner's client, whose presence another caller's stream under her writer never extends
    const { simulation, west, alice, seen } = await presentBoard();
    west.stream(users.bob, alice.client.$writerId);
    alice.stop();
    await until(simulation, seen, (rows) => rows.length === 0);
});

test("retain presence of another instance", async () => {
    // follow the board as its viewer, and stream the owner's writer on one instance
    const { simulation, world, east, west, parent } = await shareBoard();
    const bob = await openClient(world, west, users.bob);
    const seen = bob.client.presence.findMany().subscribe();
    const alice = await openClient(world, east, users.alice);
    await alice.client.presence.findMany().subscribe().ready;

    // retain a presence a call wrote on the other instance past its linger
    const viewing = await west.call(users.alice, presence, "create", {
        writerId: alice.client.$writerId,
        parent,
        activity: "viewing",
    });
    await until(simulation, seen, (rows) => rows[0]?.["activity"] === "viewing");
    await simulation.sleep(150);
    const stored = await present(west.store.ephemeral, "the west ephemeral storage")
        .database.select({ id: presence.table.id })
        .from(presence.table);
    expect(stored).toEqual([{ id: viewing.id }]);
});

test("hide presence after a revoke", async () => {
    // hide the board's presence from the viewer once the owner revokes it, though it stays
    const { simulation, east, shared, mine, seen } = await presentBoard();
    await east.call(users.alice, relationship, "delete", { id: shared.id });
    await until(simulation, seen, (rows) => rows.length === 0);
    const stored = await present(east.store.ephemeral, "the east ephemeral storage")
        .database.select({ id: presence.table.id })
        .from(presence.table);
    expect(stored).toEqual([{ id: mine.id }]);
});

test("end the presence of a crashed tab alone", async () => {
    // share two boards with a viewer, who follows their presences
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { east, west } = await serveBoards(world);
    const plans = await east.call(users.alice, board, "create", {});
    const ideas = await east.call(users.alice, board, "create", {});
    for (const { id } of [plans, ideas]) {
        await east.call(users.alice, relationship, "create", {
            object: board.reference(spaceId, id),
            relation: "viewer",
            subject: principal.user.reference("universe", users.bob),
        });
    }
    const bob = await openClient(world, west, users.bob);
    const seen = bob.client.presence.findMany().subscribe();

    // open two tabs of the owner's browser over the device the first leads
    const browsers = new BrowserSimulation(simulation);
    const objects = { board, profile, presence };
    const caller = principal.user.reference("universe", users.alice);
    const environment = browsers.environment("first");
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote: () => east.connection(users.alice),
        scope: spaceId,
        environment,
    });
    const open = async (node: string) => {
        const tab = browsers.environment(node);
        const client = ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment: tab,
            name: "notes",
            objects,
            scope: spaceId,
            caller,
            election: DeviceElection.start("notes", "build", worker, tab),
        });
        await client.$ready;

        return client;
    };
    const first = await open("first");
    const second = await open("second");

    // be on a board in each tab, then crash the second
    const { packageId } = board.policy.definition;
    const on = (id: string) => ({ packageId, type: "board", id });
    const { id } = await first.presence.create({ parent: on(plans.id), activity: "viewing" });
    await second.presence.create({ parent: on(ideas.id), activity: "editing" });
    await until(simulation, seen, (rows) => rows.length === 2);
    simulation.node("second").crash();
    await until(simulation, seen, (rows) => rows.length === 1);

    // expect the first tab's presence left, until it closes without a word
    expect((await seen.read()).map((row) => [row.id, row["activity"]])).toEqual([[id, "viewing"]]);
    await first.$close();
    await until(simulation, seen, (rows) => rows.length === 0);
});

test("retain presence that an app writes", async () => {
    // stream the owner's client, then have an app write presence for the owner
    const { simulation, world, east, parent } = await shareBoard();
    const writerId = "page";
    await east.stream(users.alice, writerId).opened;
    const alice = principal.user.reference("universe", users.alice);
    const app = principal.installation.reference(spaceId, Identifier.create("installation", world));
    const { id } = await request(
        east.store,
        presence,
        "create",
        spaceId,
        { writerId, parent, activity: "viewing" },
        subjectContext(alice, spaceId, { environment: world, actors: [app] }),
    );

    // expect it past the linger
    await simulation.sleep(150);
    const { database } = present(east.store.ephemeral, "the east ephemeral storage");
    const stored = await database.select({ id: presence.table.id }).from(presence.table);
    expect(stored).toEqual([{ id }]);
});

test("end the presence of a left page at once, a lost one's after the linger", async () => {
    // share a board whose owner streams from one page
    const simulation = testSimulation();
    const { east, west } = await serveBoards(simulation.environment("test"));
    const { id } = await east.call(users.alice, board, "create", {});
    const parent = { packageId: board.policy.definition.packageId, type: "board", id };
    const { database } = present(west.store.ephemeral, "the west ephemeral storage");
    const count = async () => (await database.select().from(presence.table)).length;

    // count the presences right after a page's socket closes with a code, and past the linger
    const close = async (code: number) => {
        const writerId = `page ${code}`;
        const page = east.stream(users.alice, writerId);
        await simulation.sleep(10);
        await east.call(users.alice, presence, "create", { writerId, parent, activity: "viewing" });
        await simulation.sleep(10);
        const before = await count();
        page.close(new ConnectionClosure(code));
        await simulation.sleep(10);
        const closed = await count();
        await simulation.sleep(100);

        return [before, closed, await count()];
    };
    expect({
        left: await close(WebSocketClosure.goingAway),
        reopened: await close(WebSocketClosure.normal),
        lost: await close(WebSocketClosure.abnormal),
    }).toEqual({ left: [1, 0, 0], reopened: [1, 1, 0], lost: [1, 1, 0] });
});

test("change many presences", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { east } = await serveBoards(world);

    // let the owner share a board, both users editing on it through their clients
    const plans = await east.call(users.alice, board, "create", {});
    await east.call(users.alice, relationship, "create", {
        object: board.reference(spaceId, plans.id),
        relation: "viewer",
        subject: principal.user.reference("universe", users.bob),
    });
    const parent = { packageId: board.policy.definition.packageId, type: "board", id: plans.id };
    const clients = [
        await openClient(world, east, users.alice),
        await openClient(world, east, users.bob),
    ];
    for (const { client } of clients) {
        // stream each writer past the linger, then be present
        await client.presence.findMany().subscribe().ready;
        await client.presence.create({ parent, activity: "editing" });
    }

    // idle only the viewer's editing presences
    const [, bob] = clients;
    await present(bob, "bob's client").client.presence.idle({
        where: { activity: "editing" },
        activity: "idle",
    });
    const rows = await present(east.store.ephemeral, "the east ephemeral storage")
        .database.select({ memberId: presence.table.memberId, activity: presence.table.activity })
        .from(presence.table);
    expect(rows.toSorted(byMember)).toEqual(
        [
            { memberId: users.alice, activity: "editing" },
            { memberId: users.bob, activity: "idle" },
        ].toSorted(byMember),
    );
});

test("follow presence across clients", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east, west } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});
        await east.call(users.alice, relationship, "create", {
            object: board.reference(spaceId, plans.id),
            relation: "viewer",
            subject: principal.user.reference("universe", users.bob),
        });

        // follow the owner's presence from the other instance
        const alice = await openClient(world, east, users.alice);
        const bob = await openClient(world, west, users.bob);
        await alice.client.presence.findMany().subscribe().ready;
        const seen = bob.client.presence.findMany().subscribe();
        await alice.client.presence.create({
            parent: {
                packageId: board.policy.definition.packageId,
                type: "board",
                id: plans.id,
            },
            activity: "editing",
            cursor: 3,
        });
        await until(simulation, seen, (rows) => rows.length === 1);
        expect((await seen.read()).map((row) => [row.member?.id, row["cursor"]])).toEqual([
            [users.alice, 3],
        ]);

        // deliver her reaction to the board's readers on the other instance
        const listening = new AbortController();
        onTestFinished(() => listening.abort());
        const reactions = bob.client.$broadcasts(board, plans.id, listening.signal);
        const received = reactions.next();
        await alice.client.$broadcast(board, plans.id, { reaction: "👍" });
        expect((await simulation.wait(received)).value).toEqual({ reaction: "👍" });

        // let her presence go once her client stops following
        alice.stop();
        await until(simulation, seen, (rows) => rows.length === 0);
    })();
});

test("find presence by its parent", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east, west } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});
        await east.call(users.alice, relationship, "create", {
            object: board.reference(spaceId, plans.id),
            relation: "viewer",
            subject: principal.user.reference("universe", users.bob),
        });

        // follow the board's presences from the other instance
        const parent = {
            packageId: board.policy.definition.packageId,
            type: "board",
            id: plans.id,
        };
        const alice = await openClient(world, east, users.alice);
        const bob = await openClient(world, west, users.bob);
        await alice.client.presence.findMany().subscribe().ready;
        const seen = bob.client.presence.findMany({ where: { parent } }).subscribe();
        await alice.client.presence.create({ parent, activity: "editing", cursor: 3 });
        await until(simulation, seen, (rows) => rows.length === 1);
        expect((await seen.read()).map((row) => row.member?.id)).toEqual([users.alice]);
    })();
});

test("refuse one ephemeral query alone", async () => {
    // follow presence beside cursors, which the instance does not serve
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { east } = await serveBoards(world);
    const plans = await simulation.wait(east.call(users.alice, board, "create", {}));
    const { client } = await openClient(world, east, users.alice);
    const cursors = client.cursor.findMany().subscribe();
    const refused = refusal(cursors.ready);
    const seen = client.presence.findMany().subscribe();
    const parent = {
        packageId: board.policy.definition.packageId,
        type: "board",
        id: plans.id,
    };
    await simulation.wait(client.presence.create({ parent, activity: "editing" }));
    await until(simulation, seen, (rows) => rows.length === 1);

    // expect the refusal of the cursors, and the presence beside it
    expect({
        refused: await simulation.wait(refused),
        seen: (await seen.read()).map((row) => row["activity"]),
    }).toEqual({
        refused: ["NOT_FOUND", "TYPE_NOT_FOUND", "object type 'cursor' not found"],
        seen: ["editing"],
    });
});

test("search presence beside stored objects", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});
        const alice = await openClient(world, east, users.alice);
        await alice.client.presence.create({
            parent: { packageId: board.policy.definition.packageId, type: "board", id: plans.id },
            activity: "editing",
        });

        // search the board and her presence on it together
        const searched = alice.client.$search("", { types: [board, presence], limit: 5 });
        onTestFinished(() => searched.close());
        await simulation.wait(searched.ready);

        expect((await searched.read()).hits.map((hit) => hit.reference.type)).toEqual([
            "presence",
            "board",
        ]);
    })();
});

test("leave presence out of undo", async () => {
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});
        const alice = await openClient(world, east, users.alice);

        // show and move her cursor, then undo
        const parent = {
            packageId: board.policy.definition.packageId,
            type: "board",
            id: plans.id,
        };
        const shown = await alice.client.presence.create({ parent, activity: "editing", cursor: 3 })
            .predicted;
        await alice.client.presence.update({ id: shown.id, cursor: 4 }).predicted;
        const isUndone = await alice.client.$undoStack.undo().predicted;

        // find nothing to undo, the cursor where she moved it
        const shownRows = alice.client.presence.findMany().subscribe();
        await shownRows.ready;
        const [row] = await shownRows.read();
        expect([isUndone, row?.["cursor"]]).toEqual([false, 4]);
    })();
});

test("deliver events to new readers", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east, west } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});

        // listen for the board's events as bob before he may read it
        const alice = await openClient(world, east, users.alice);
        const bob = await openClient(world, west, users.bob);
        const boards = bob.client.board.findMany().subscribe();
        const listening = new AbortController();
        onTestFinished(() => listening.abort());
        const received = bob.client.$broadcasts(board, plans.id, listening.signal).next();

        // grant him the board and deliver her reaction once his replicas have it and follow its events
        await east.call(users.alice, relationship, "create", {
            object: board.reference(spaceId, plans.id),
            relation: "viewer",
            subject: principal.user.reference("universe", users.bob),
        });
        await until(simulation, boards, (rows) => rows.length === 1);
        await bob.client.presence.findMany().subscribe().ready;
        await alice.client.$broadcast(board, plans.id, { reaction: "👋" });
        expect((await simulation.wait(received)).value).toEqual({ reaction: "👋" });
    })();
});

test("count live viewers", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { east, west } = await serveBoards(world);
        const plans = await east.call(users.alice, board, "create", {});
        await simulation.jump(simulation.clock.now() + 1);
        const notes = await east.call(users.alice, board, "create", {});
        for (const shared of [plans, notes]) {
            await east.call(users.alice, relationship, "create", {
                object: board.reference(spaceId, shared.id),
                relation: "viewer",
                subject: principal.user.reference("universe", users.bob),
            });
        }
        const card = await east.call(users.alice, profile, "create", {
            parent: { id: plans.id },
            name: "Alice",
        });

        // show the viewer each board with the presence on it and the profile each presence refers to
        const alice = await openClient(world, east, users.alice);
        const bob = await openClient(world, west, users.bob);
        await alice.client.presence.findMany().subscribe().ready;
        await alice.client.presence.create({
            parent: {
                packageId: board.policy.definition.packageId,
                type: "board",
                id: plans.id,
            },
            activity: "editing",
            profile: profile.reference(card.scope, card.id),
        });
        const boards = bob.client.board
            .findMany({
                orderBy: { createdAt: "asc" },
                with: { presences: { with: { profile: true } } },
            })
            .subscribe();
        await boards.ready;
        const shown = async () =>
            (await boards.read()).map((row) =>
                row.presences.map((entry) => [entry.activity, entry.profile?.name]),
            );
        await until(simulation, boards, (rows) =>
            rows.some((row) => row.presences.some((entry) => entry.profile?.name === "Alice")),
        );
        expect(await shown()).toEqual([[["editing", "Alice"]], []]);

        // take only the presences the relation's condition selects
        const filtered = bob.client.board
            .findMany({
                orderBy: { createdAt: "asc" },
                with: { presences: { where: { activity: "idle" } } },
            })
            .subscribe();
        await filtered.ready;
        expect((await filtered.read()).map((row) => row.presences.length)).toEqual([0, 0]);
        await filtered.close();

        // count each board's live viewers locally
        const counts = bob.client.board
            .findMany({
                orderBy: { createdAt: "asc" },
                extras: { viewers: Expression.rollup("count", "presences") },
            })
            .subscribe();
        await counts.ready;
        const viewers = async () => (await counts.read()).map((row) => ({ count: row.viewers }));
        expect(await viewers()).toEqual([{ count: 1 }, { count: 0 }]);

        // count none once the viewer's presence goes, and forget her profile
        alice.stop();
        await until(simulation, counts, (rows) => rows[0]?.viewers === 0);
        await until(simulation, boards, (rows) => rows.every((row) => row.presences.length === 0));
        expect(await shown()).toEqual([[], []]);

        // refuse conditions relating the other storage's objects, and those on a count of them
        const { board: boardsOf } = bob.client;
        const refusals = [
            () => boardsOf.findMany({ where: { presences: {} } }).subscribe(),
            () =>
                boardsOf
                    .findMany({
                        where: { viewers: { gt: 0 } },
                        extras: { viewers: Expression.rollup("count", "presences") },
                    })
                    .subscribe(),
        ].map((read) => refusal(read));
        const refused = [
            "BAD_REQUEST",
            "RELATION_ACROSS_ORIGIN_INVALID",
            "relation 'presences' of object board is invalid: has another origin",
        ];
        expect(await Promise.all(refusals)).toEqual([refused, refused]);
    })();
});

test("end a presence stream once a release narrows who reads it", async () => {
    // follow presence
    const simulation = testSimulation();
    const { west } = await serveBoards(simulation.environment("test"));
    const stream = west.stream(users.bob, "follower");
    await simulation.wait(stream.opened);

    // serve the same rules from a build, then let members alone read their own presence
    const states: boolean[] = [];
    for (const served of [boardsPackage, closedBoardsPackage]) {
        west.store.apply([await testBuiltin(defineServer(served, {}))], []);
        await simulation.sleep(1_000);
        states.push(stream.isEnded());
    }

    // expect the stream to end at the narrower rule alone, long before its session lapses
    expect(states).toEqual([false, true]);
});

test("finish serving types before closing", async () => {
    // keep presence over a durable database's tracker
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const durable = await storage.connect(storage.database.tables);
    const ephemeral = present(
        await EphemeralStorage.open(spaceId, [presence], durable.tracker, (tables) =>
            sqlite.connectBunSqlite(":memory:", tables, { environment: world }),
        ),
        "the ephemeral storage",
    );

    // serve cursors, then close at once
    ephemeral.serve([cursor]);
    const ready = ephemeral.ready();
    await ephemeral[Symbol.asyncDispose]();

    await expect(ready).resolves.toBeUndefined();
});

/** Serve boards from two instances over one durable database. */
async function serveBoards(world: Environment) {
    // store the boards, their access and requests in one durable database
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { board, profile }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // serve them from two instances sharing presence over their database's tracker
    const instance = async () => {
        const durable = await storage.connect(storage.database.tables);
        const ephemeral = present(
            await EphemeralStorage.open(
                spaceId,
                [presence, board, profile],
                durable.tracker,
                (tables) => sqlite.connectBunSqlite(":memory:", tables, { environment: world }),
                { linger: 50 },
            ),
            "the ephemeral storage",
        );
        onTestFinished(() => ephemeral[Symbol.asyncDispose]());
        const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: [testLocal(defineServer(boardsPackage, {}))],
            ephemeral,
            callKey: testCallKey,
            events: await testEvents(durable, world),
            origin: {
                package: presence.package,
            },
        });

        const served = TestObjectStore.serve(store);

        onTestFinished(() => served[Symbol.asyncDispose]());

        return {
            store,
            /** Connect to the instance as a user. */
            connection: (as: Identifier<"user">) => served.as(as).connect(boardsPackage),
            /** Call a method as a user. */
            call: async <Object extends ObjectType, Name extends CallableName<Object>>(
                as: Identifier<"user">,
                object: Object,
                name: Name,
                input: NoInfer<RequestInput<Object, Name>>,
            ) => request(store, object, name, spaceId, input, context(as, world).context),
            /** Stream the space's presence as a user under a writer, discarding every page. */
            stream: (as: Identifier<"user">, writerId: string) => {
                // read the pages in the background until closed, ending before the databases close
                const { context: streamed, controller } = context(as, world);
                const pages = store.source.relay(
                    {
                        ...store.source.ephemeralPublication.subscription({
                            name: "ephemeral",
                            scope: spaceId,
                            target: spaceId,
                            parameters: {
                                writerId,
                                queries: { presences: presence.query() },
                            },
                        }),
                        revision: FOLLOWER_REVISION,
                    },
                    streamed,
                );
                const opened = Promise.withResolvers<void>();
                let isEnded = false;
                const reading = (async () => {
                    for await (const page of pages) {
                        // discard the page
                        void page;
                        opened.resolve();
                    }
                    isEnded = true;
                })().catch((error: unknown) => {
                    if (error !== controller.signal.reason) {
                        throw error;
                    }
                });
                onTestFinished(async () => {
                    controller.abort();
                    await reading;
                });

                return {
                    opened: opened.promise,
                    isEnded: () => isEnded,
                    close: (reason?: ConnectionClosure) => controller.abort(reason),
                };
            },
        };
    };

    return { east: await instance(), west: await instance() };
}

/** Serve a board its owner shares with a viewer from two instances of a world of its own. */
async function shareBoard() {
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { east, west } = await serveBoards(world);
    const plans = await east.call(users.alice, board, "create", {});
    const shared = await east.call(users.alice, relationship, "create", {
        object: board.reference(spaceId, plans.id),
        relation: "viewer",
        subject: principal.user.reference("universe", users.bob),
    });
    const parent = { packageId: board.policy.definition.packageId, type: "board", id: plans.id };

    return { simulation, world, east, west, plans, shared, parent };
}

/** Share a board, its owner present on one instance and seen by the viewer on the other. */
async function presentBoard() {
    // be present through the owner's client
    const shared = await shareBoard();
    const { simulation, world, east, west, parent } = shared;
    const alice = await openClient(world, east, users.alice);
    await alice.client.presence.findMany().subscribe().ready;
    const mine = await alice.client.presence.create({ parent, activity: "editing", cursor: 0 });

    // see it through the viewer's client
    const bob = await openClient(world, west, users.bob);
    const seen = bob.client.presence.findMany().subscribe();
    await until(simulation, seen, (rows) => rows.length === 1);

    return { ...shared, alice, mine, seen };
}

/** Build a user's request context with a separate cancellation. */
function context(as: Identifier<"user">, world: Environment) {
    const controller = new AbortController();
    onTestFinished(() => controller.abort());

    return {
        controller,
        context: subjectContext(principal.user.reference("universe", as), spaceId, {
            environment: world,
            signal: controller.signal,
        }),
    };
}

/** Open a user's client of the boards over one instance, with cursors it does not serve. */
async function openClient(
    world: Environment,
    instance: { readonly connection: (user: Identifier<"user">) => ObjectConnection },
    as: Identifier<"user">,
) {
    // store the boards and presence in a local database
    const objects = { board, profile, presence, cursor };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });

    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", as),
        remote: instance.connection(as),
    });

    // run until stopped, failing on any captured failure
    const controller = new AbortController();
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
        await client.$close();
        await storage.close();
        expect(worldTelemetry(world).exceptions()).toEqual([]);
    });

    return { client, stop: () => controller.abort() };
}

/** Wait on the world until a live query's value passes a check. */
async function until<Value>(
    simulation: Simulation,
    query: Subscription<Value>,
    check: (value: Value) => boolean,
): Promise<void> {
    await simulation.wait(passed(query, check));
}

/** Read a live query's values until one passes a check. */
async function passed<Value>(
    query: Subscription<Value>,
    check: (value: Value) => boolean,
): Promise<void> {
    const stop = new AbortController();
    try {
        for await (const { value } of Subscription.watch(query, stop.signal)) {
            if (check(value)) {
                return;
            }
        }
    } finally {
        stop.abort();
    }
    throw new Error("the query stopped before its value passed the check");
}

/** Order presences by their member. */
function byMember(left: { memberId: string }, right: { memberId: string }): number {
    return left.memberId.localeCompare(right.memberId);
}

/** Read the next page of a sync stream, refusing an ended stream. */
async function nextPage(pages: AsyncGenerator<Page>): Promise<Page> {
    const read = await pages.next();
    if (read.done === true) {
        throw new TypeError("the sync stream ended");
    }

    return read.value;
}
