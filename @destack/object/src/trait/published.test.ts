import { EVERY_SCOPE } from "../method/kind.ts";
import { TaskGroup } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { ChannelReplica } from "../client/browser.ts";
import { DeviceElection } from "../client/election.ts";
import { ObjectType } from "../object/object.ts";
import { deviceDatabase, deviceWorker } from "../../tests/fixture/browser.ts";
import {
    TestObjectStore,
    testSimulation,
    settleControl,
    testEvents,
    serversOf,
    subjectContext,
} from "../test/index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { TestAccess } from "@destack/access/test";
import { Caller, principal, relation, resource, through, union } from "@destack/access";
import { defineDatabase, eq, TABLE } from "@destack/db";
import type { Environment } from "@destack/environment";
import { Identifier, present, schema } from "@destack/schema";
import {
    type Call,
    ObjectTypeReference,
    type Page,
    Scope,
    RequestId,
    type Subscription,
} from "@destack/sync";
import { defineObject, field, published, DURABLE_PUBLICATION, RICH_TEXT } from "../index.ts";
import { Published } from "./published.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";
import { ObjectStore } from "../server/index.ts";
import { Package } from "../declare/package.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { brand } from "../../tests/fixture/brand.ts";
import { claim } from "../../tests/fixture/claim.ts";
import { Claim, Claimant } from "../claim/claim.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { ControlLoop } from "@destack/db/database";
import { tablesOf } from "../stack/db.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";

/** The space the notes live in. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

/** Another space, outside the notes' chain. */
const otherSpaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000003");

/** Notes their space publishes to the universe while shared, which anyone reads once shared. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            body: field.string(),
            visibility: field.enum(["shared", "private"] as const),
        },
        access: {
            attributes: { visibility: "string" },
            permissions: {
                read: union(relation("owner"), resource({ visibility: "shared" })),
                write: relation("owner"),
            },
        },
        traits: [published({ to: "universe", where: { visibility: "shared" } })],
    },
    (method) => ({
        create: method.create({ fields: ["title", "body", "visibility"] }),
        update: method.update({ fields: ["title", "visibility"] }),
        delete: method.delete(),
        list: method.list(),
    }),
);

/** Scribbles the universe does not follow. */
const scribble = defineObject({
    name: "scribble",
    plural: "scribbles",
    title: t`${plural(argument("count"), { one: "scribble", other: "scribbles" })}`,
    scope: space,
    fields: { title: field.string() },
    access: {
        permissions: { read: relation("owner") },
        relations: { owner: { subjects: [principal.user] } },
    },
});

/** Excerpts their space publishes to the universe with the note they quote. */
const excerpt = defineObject(
    {
        name: "excerpt",
        plural: "excerpts",
        title: t`${plural(argument("count"), { one: "excerpt", other: "excerpts" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            note: field.reference(note),
        },
        access: {
            permissions: {
                read: union(relation("owner"), through("note", "read")),
                write: relation("owner"),
            },
        },
        traits: [published({ to: "universe" })],
    },
    (method) => ({
        create: method.create({ fields: ["title", "note"] }),
        list: method.list(),
    }),
);

/** Listings a space publishes while public. */
const listing = defineObject(
    {
        name: "listing",
        plural: "listings",
        title: t`${plural(argument("count"), { one: "listing", other: "listings" })}`,
        scope: space,
        owner: "publisher",
        fields: {
            author: field.reference(principal.user).caller(),
            publisher: field.reference(space).relate("publisher"),
            title: field.string(),
            visibility: field.enum(["public", "unlisted", "private"] as const),
        },
        access: {
            attributes: { visibility: "string" },
            permissions: {
                read: union(
                    relation("author"),
                    resource({ visibility: { in: ["public", "unlisted"] } }),
                    through("publisher", "read"),
                ),
                list: resource({ visibility: "public" }),
                write: relation("author"),
            },
        },
        traits: [published({ to: "universe", where: { visibility: "public" } })],
    },
    (method) => ({
        create: method.create({
            fields: ["publisher", "title", "visibility"],
        }),
        list: method.list(),
    }),
);

/** Badges the universe keeps itself, which anyone reads. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
        scope: "universe",
        fields: {
            author: field.reference(principal.user).caller(),
            title: field.string(),
            visibility: field.enum(["public", "private"] as const),
        },
        access: {
            attributes: { visibility: "string" },
            permissions: {
                read: union(relation("author"), resource({ visibility: "public" })),
                list: resource({ visibility: "public" }),
                write: relation("author"),
            },
        },
    },
    (method) => ({
        create: method.create({ permission: "write", fields: ["title", "visibility"] }),
        list: method.list(),
    }),
);

/** Stars their space publishes to the universe while the object they star publishes. */
const star = defineObject(
    {
        name: "star",
        plural: "stars",
        title: t`${plural(argument("count"), { one: "star", other: "stars" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            object: field.reference(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [published({ to: "universe" })],
    },
    (method) => ({ create: method.create({ fields: ["object"] }) }),
);

test("publish matching objects up as whole rows", async () => {
    // publish a shared note and keep a private one
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const shared = await notes.create("Plan", "shared");
    await notes.create("Diary", "private");
    const read = async () => {
        await settleControl(owner);

        return universe.database
            .select({
                title: note.table.title,
                body: note.table.body,
                visibility: note.table.visibility,
            })
            .from(note.table);
    };
    const shown = await read();

    // rename it, then make it private
    await notes.update(shared, { title: "Plans" });
    const renamed = await read();
    await notes.update(shared, { visibility: "private" });
    const withdrawn = await read();

    // expect the shared note whole, renamed, then gone once private
    expect({ shown, renamed, withdrawn }).toEqual({
        shown: [{ title: "Plan", body: "secret", visibility: "shared" }],
        renamed: [{ title: "Plans", body: "secret", visibility: "shared" }],
        withdrawn: [],
    });
});

test("list published objects at their target", async () => {
    // publish frank's shared note and his excerpt of it, and keep his private note
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const shared = await notes.create("Plan", "shared");
    await notes.create("Diary", "private");
    const context = userContext(users.frank, spaceId, { environment: world });
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            excerpt.call("create", {
                spaceId,
                title: "Intro",
                note: { scope: spaceId, id: shared },
            }),
        ],
    });
    await settleControl(owner);

    // serve the followed types at the universe over HTTP, as the universe serves its catalogue
    const handle = Package.of(note.package, { objects: [note, excerpt] });
    const served = TestObjectStore.serve(universe, {
        packages: [universe.implement(handle, [note, excerpt])],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    // list the notes and excerpts at the universe as frank, and as grace, in the store and over HTTP
    const titles = async (user: Identifier<"user">, type: typeof note | typeof excerpt) => {
        const access = userContext(user, Scope.universe.id, { environment: world }).access();
        const listed = await universe.query(access, type.call("list", type.in(Scope.universe.id)));

        return schema
            .looseObject({ items: schema.array(schema.looseObject({ title: schema.string() })) })
            .parse(listed)
            .items.map((item) => item.title);
    };
    const fetched = async (user: Identifier<"user">) => {
        const client = served.as(principal.user.reference("universe", user)).client(handle);
        const listed = {
            notes: await client.note.findMany({ scope: Scope.universe.id }),
            excerpts: await client.excerpt.findMany({ scope: Scope.universe.id }),
        };

        return {
            notes: listed.notes.map((row) => row.title),
            excerpts: listed.excerpts.map((row) => row.title),
        };
    };
    const read = async (user: Identifier<"user">) => ({
        notes: await titles(user, note),
        excerpts: await titles(user, excerpt),
    });

    // expect the shared note and its excerpt for both, the excerpt read through its note
    expect({
        frank: await read(users.frank),
        grace: await read(users.grace),
        fetched: { frank: await fetched(users.frank), grace: await fetched(users.grace) },
    }).toEqual({
        frank: { notes: ["Plan"], excerpts: ["Intro"] },
        grace: { notes: ["Plan"], excerpts: ["Intro"] },
        fetched: {
            frank: { notes: ["Plan"], excerpts: ["Intro"] },
            grace: { notes: ["Plan"], excerpts: ["Intro"] },
        },
    });
});

test("list published objects from another space", async () => {
    // publish frank's shared note to the universe
    const { world, owner, universe } = await openPublishing();
    await noteClient(world, owner).create("Plan", "shared");
    await settleControl(owner);

    // follow the universe's notes as grace through a space that does not serve them
    const reader = await openReader(world, universe, [note]);
    const titles = await relayedTitles(reader, world, users.grace, {
        notes: note.query({ scope: EVERY_SCOPE }),
    });

    // expect the shared note in the first complete page
    expect(titles).toEqual(["Plan"]);
});

test("list a published object whose owner scope lives outside the reader's chain", async () => {
    // publish a public listing for its own space, and keep an unlisted and a private one
    const { world, owner, universe } = await openPublishing();
    const context = userContext(users.frank, spaceId, { environment: world });
    const publisher = { scope: Scope.universe.id, id: spaceId };
    const listed = [
        ["Home", "public"],
        ["Draft", "unlisted"],
        ["Secret", "private"],
    ] as const;
    for (const [title, visibility] of listed) {
        await owner.mutate(context.access(), {
            id: RequestId.create(world),
            calls: [listing.call("create", { spaceId, publisher, title, visibility })],
        });
    }
    await settleControl(owner);

    // follow the listings as grace through a space without their chain
    const reader = await openReader(world, universe, [listing]);
    const titles = await relayedTitles(reader, world, users.grace, {
        listings: listing.query({ scope: EVERY_SCOPE }),
    });
    const held = await reader.database.select({ title: listing.table.title }).from(listing.table);

    // expect only the public listing, decided as published
    expect({ titles, held }).toEqual({ titles: ["Home"], held: [{ title: "Home" }] });
});

test("follow published objects at the universe as a non-member", async () => {
    // publish a public listing and an unlisted one
    const { world, owner, universe } = await openPublishing();
    const context = userContext(users.frank, spaceId, { environment: world });
    const publisher = { scope: Scope.universe.id, id: spaceId };
    for (const [title, visibility] of [
        ["Home", "public"],
        ["Draft", "unlisted"],
    ] as const) {
        await owner.mutate(context.access(), {
            id: RequestId.create(world),
            calls: [listing.call("create", { spaceId, publisher, title, visibility })],
        });
    }
    await settleControl(owner);

    // follow the listings of every scope at the universe as grace
    const titles = await relayedTitles(universe, world, users.grace, {
        listings: listing.query({ scope: EVERY_SCOPE }),
    });

    // expect the public listing
    expect(titles).toEqual(["Home"]);
});

test("follow new universe types on a synced device", async () => {
    // publish a public listing
    const { world, owner, universe, simulation } = await openPublishing();
    const context = userContext(users.frank, spaceId, { environment: world });
    const publisher = { scope: Scope.universe.id, id: spaceId };
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            listing.call("create", { spaceId, publisher, title: "Home", visibility: "public" }),
        ],
    });
    await settleControl(owner);

    // badge the universe itself
    const universal = userContext(users.frank, Scope.universe.id, { environment: world });
    await universe.mutate(universal.access(), {
        id: RequestId.create(world),
        calls: [badge.call("create", { title: "Verified", visibility: "public" })],
    });

    // open grace's tab over a device served from a browser's worker
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = ObjectType.keyed([excerpt, listing, badge]);
    const caller = principal.user.reference(Scope.universe.id, users.grace);
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference(Scope.universe.id, "device-browser"),
        remote: () => universe.asRemote(Caller.of(caller)),
        environment,
        scope: Scope.universe.id,
    });
    const election = DeviceElection.start("notes", "build", worker, environment);
    onTestFinished(() => election.close());
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    const at = tab.$at(Scope.universe.id, objects);
    await at.$ready;

    // follow only the excerpts at the universe, until synced
    const excerpts = ObjectTypeReference.key(excerpt.typeReference);
    await present(at[excerpts], "the excerpt client").findMany({ scope: EVERY_SCOPE }).subscribe()
        .ready;

    // follow the listings and the badges in one reshape
    const listings = ObjectTypeReference.key(listing.typeReference);
    const badges = ObjectTypeReference.key(badge.typeReference);
    const listed = present(at[listings], "the listing client")
        .findMany({ scope: EVERY_SCOPE, orderBy: { title: "asc" } })
        .subscribe();
    const badged = present(at[badges], "the badge client").findMany({}).subscribe();
    await Promise.all([listed.ready, badged.ready]);

    // expect the public listing and the badge
    const found = { listings: await listed.read(), badges: await badged.read() };
    expect({
        listings: found.listings.map((each) => each["title"]),
        badges: found.badges.map((each) => each["title"]),
    }).toEqual({ listings: ["Home"], badges: ["Verified"] });
});

test("withdraw a deleted object", async () => {
    // publish a shared note, then delete it
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const shared = await notes.create("Plan", "shared");
    const ids = async () => {
        await settleControl(owner);
        const rows = await universe.database.select({ id: note.table.id }).from(note.table);

        return rows.map((row) => row.id);
    };
    const shown = await ids();
    await notes.delete(shared);

    // expect it at the universe, then gone, as the space has no other note
    expect({ shown, deleted: await ids() }).toEqual({ shown: [shared], deleted: [] });
});

test("withdraw an object with the object it references", async () => {
    // publish an excerpt with the shared note it quotes
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const quoted = await notes.create("Plan", "shared");
    await quote(world, owner, "Intro", quoted);
    await settleControl(owner);
    const shown = await publishedTitles(universe);

    // make the note private
    await notes.update(quoted, { visibility: "private" });
    await settleControl(owner);
    const withdrawn = await publishedTitles(universe);

    // expect both at the universe, then neither
    expect({ shown, withdrawn }).toEqual({
        shown: { notes: ["Plan"], excerpts: ["Intro"] },
        withdrawn: { notes: [], excerpts: [] },
    });
});

test("publish the objects of an added type", async () => {
    // quote a shared note, and push the notes alone
    const { world, owner, universe } = await openPublishing();
    const quoted = await noteClient(world, owner).create("Plan", "shared");
    await quote(world, owner, "Intro", quoted);
    await Published.push(owner, [note], spaceId);
    const before = await publishedTitles(universe);

    // push the excerpts with them, with no change of either
    await Published.push(owner, [note, excerpt], spaceId);
    const added = await publishedTitles(universe);

    // expect the excerpt beside the note
    expect({ before, added }).toEqual({
        before: { notes: ["Plan"], excerpts: [] },
        added: { notes: ["Plan"], excerpts: ["Intro"] },
    });
});

test("hold an object until the object it references publishes", async () => {
    // quote a private note, which the universe lacks, then share it
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const quoted = await notes.create("Plan", "private");
    const context = userContext(users.frank, spaceId, { environment: world });
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            excerpt.call("create", {
                spaceId,
                title: "Intro",
                note: { scope: spaceId, id: quoted },
            }),
        ],
    });
    const titles = async () => {
        await settleControl(owner);
        const rows = await universe.database
            .select({ title: excerpt.table.title })
            .from(excerpt.table);

        return rows.map((row) => row.title);
    };
    const held = await titles();
    await notes.update(quoted, { visibility: "shared" });

    // expect the excerpt held at home, then published once its note is
    expect({ held, published: await titles() }).toEqual({ held: [], published: ["Intro"] });
});

test("hold a star until the object it stars publishes", async () => {
    // star a private note, then share it
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const starred = await notes.create("Plan", "private");
    const context = userContext(users.frank, spaceId, { environment: world });
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            star.call("create", {
                spaceId,
                object: {
                    packageId: note.package.id,
                    type: note.name,
                    scope: spaceId,
                    id: starred,
                },
            }),
        ],
    });
    const stars = async () => {
        await settleControl(owner);
        const rows = await universe.database.select({ id: star.table.objectId }).from(star.table);

        return rows.map((row) => row.id);
    };
    const held = await stars();
    await notes.update(starred, { visibility: "shared" });

    // expect the star held at home, then published once its note is
    expect({ held, published: await stars() }).toEqual({ held: [], published: [starred] });
});

test("publish a chain of references in one push", async () => {
    // star an excerpt of a private note, then share the note
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const quoted = await notes.create("Plan", "private");
    const context = userContext(users.frank, spaceId, { environment: world });
    const [created] = await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            excerpt.call("create", {
                spaceId,
                title: "Intro",
                note: { scope: spaceId, id: quoted },
            }),
        ],
    });
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            star.call("create", {
                spaceId,
                object: {
                    packageId: excerpt.package.id,
                    type: excerpt.name,
                    scope: spaceId,
                    id: created.id,
                },
            }),
        ],
    });
    const counts = async () => {
        await settleControl(owner);
        const read = (table: typeof note.table | typeof excerpt.table | typeof star.table) =>
            universe.database.select({ id: table.id }).from(table);

        return [
            (await read(note.table)).length,
            (await read(excerpt.table)).length,
            (await read(star.table)).length,
        ];
    };
    const held = await counts();
    await notes.update(quoted, { visibility: "shared" });

    // expect the note, its excerpt and the star held, then all published together
    expect({ held, shared: await counts() }).toEqual({ held: [0, 0, 0], shared: [1, 1, 1] });
});

test("refuse publishing guarded fields or reads resting on relationships", () => {
    // publish memos whose body only their owner reads
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            body: field.text(RICH_TEXT).guard({ read: "write" }),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [published({ to: "universe" })],
    });

    // publish sketches whose owners are relationships beside their rows
    const sketch = defineObject(
        {
            name: "sketch",
            plural: "sketches",
            title: t`${plural(argument("count"), { one: "sketch", other: "sketches" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: { read: relation("owner") },
                relations: { owner: { subjects: [principal.user] } },
            },
            traits: [published({ to: "universe" })],
        },
        (method) => ({ list: method.list() }),
    );

    // expect both refused: the memo's guarded body, and the sketch's relationships
    expect([refused(memo), refused(sketch)]).toEqual([
        "published object 'memo' is invalid: field 'body' is guarded",
        "published object 'sketch' is invalid: permission 'read' reads relationships",
    ]);
});

test("leave a replicated scope to its own store", async () => {
    // push the notes of a scope outside the store's chain, as a store replicating it would
    const { world, owner, universe } = await openPublishing();
    await openSpace(owner.database, world, otherSpaceId);
    await Published.push(owner, [note], otherSpaceId);

    // expect nothing pushed and nothing refused
    expect(await universe.database.select({ id: note.table.id }).from(note.table)).toEqual([]);
});

test("refuse pages outside the published chain", async () => {
    // apply pages directly at the universe, as the space unless another signs
    const { owner, universe } = await openPublishing();
    const subscription: Subscription = {
        name: "note.publish",
        publication: DURABLE_PUBLICATION,
        scope: spaceId,
        target: Scope.universe.id,
        parameters: { queries: { note: { object: "note", package: note.package.id } } },
        revision: await owner.database.log.position(),
    };
    const apply = (changed: Partial<Subscription>, signer = spacePrincipal(spaceId)) =>
        universe.asRemote(Caller.of(signer)).apply({ ...subscription, ...changed }, []);

    // expect the position-less replica, then each refusal
    expect({
        position: await apply({}),
        outside: await refusal(apply({ target: otherSpaceId })),
        sender: await refusal(apply({}, spacePrincipal(otherSpaceId))),
        publication: await refusal(apply({ publication: "access" })),
        unfollowed: await refusal(
            apply({
                parameters: {
                    queries: { scribble: { object: "scribble", package: scribble.package.id } },
                },
            }),
        ),
    }).toEqual({
        position: {},
        outside: [
            "BAD_REQUEST",
            "SCOPE_OUTSIDE_CHAIN_INVALID",
            `scope '${otherSpaceId}' is invalid: outside the scope chain of '${spaceId}'`,
        ],
        sender: [
            "FORBIDDEN",
            "PUBLISHER_OUTSIDE_SCOPE_DENIED",
            `publisher '${otherSpaceId}' is forbidden: a scope outside the chain of '${spaceId}' below 'universe' cannot publish its rows`,
        ],
        publication: [
            "BAD_REQUEST",
            "PUBLICATION_INVALID",
            "publication 'access' is invalid: only queries publish",
        ],
        unfollowed: ["NOT_FOUND", "TYPE_NOT_FOUND", "object type 'scribble' not found"],
    });
});

test("refuse rows outside the publishing scope", async () => {
    // read the page publishing a shared note, as the space sends it
    const { world, owner, universe } = await openPublishing();
    const notes = noteClient(world, owner);
    const shared = await notes.create("Plan", "shared");
    await settleControl(owner);
    const subscription: Subscription = {
        name: "note.publish",
        publication: DURABLE_PUBLICATION,
        scope: spaceId,
        target: Scope.universe.id,
        parameters: {
            queries: {
                note: { object: "note", package: note.package.id, where: { visibility: "shared" } },
            },
        },
        revision: await owner.database.log.position(),
    };
    const reading = new AbortController();
    const follower = { subject: owner.principal };
    let page: Page | undefined;
    for await (const each of owner.source.replicate(
        subscription,
        undefined,
        follower,
        reading.signal,
    )) {
        page = each;
        break;
    }
    const sent = present(page, "the published page");
    const apply = (changes: Page["changes"]) =>
        refusal(
            universe
                .asRemote(Caller.of(spacePrincipal(spaceId)))
                .apply(subscription, [{ ...sent, changes }]),
        );
    const [change] = sent.changes;
    const written = present(change, "the published note");

    // send it into another scope, into another table, then over a note stored in another scope
    const elsewhere = await apply([{ ...written, row: { ...written.row, scope: otherSpaceId } }]);
    const table = await apply([{ ...written, table: scribble.table[TABLE].sqlName }]);
    await universe.database.transaction((transaction) =>
        transaction.log.asReplica(() =>
            transaction
                .update(note.table)
                .set({ scope: otherSpaceId })
                .where(eq(note.table.id, schema.identifier("note").parse(shared)))
                .execute(),
        ),
    );
    const stored = await apply([written]);

    // expect each refused
    expect({ elsewhere, table, stored }).toEqual({
        elsewhere: [
            "FORBIDDEN",
            "ROW_OUTSIDE_SCOPE_DENIED",
            `note '${shared}' is forbidden: scope '${spaceId}' cannot write it`,
        ],
        table: [
            "FORBIDDEN",
            "TABLE_DENIED",
            `table '${scribble.table[TABLE].sqlName}' is forbidden: a publisher cannot write it`,
        ],
        stored: [
            "FORBIDDEN",
            "ROW_OUTSIDE_SCOPE_DENIED",
            `note '${shared}' is forbidden: scope '${spaceId}' cannot write it`,
        ],
    });
});

test("refuse rows of an owner outside the publishing scope", async () => {
    // publish a listing of the space, whose owner is its publisher
    const { world, owner, universe } = await openPublishing();
    const context = userContext(users.frank, spaceId, { environment: world });
    const publisher = { scope: Scope.universe.id, id: spaceId };
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            listing.call("create", { spaceId, publisher, title: "Home", visibility: "public" }),
        ],
    });
    await settleControl(owner);
    const read = async () =>
        await universe.database
            .select({ publisher: listing.table.publisherId, title: listing.table.title })
            .from(listing.table);
    const first = await read();

    // name another space as the publisher at the listing's home, and push it again
    await owner.database.transaction((transaction) =>
        transaction.log.asReplica(() =>
            transaction
                .update(listing.table)
                .set({ publisherId: otherSpaceId, title: "Other" })
                .execute(),
        ),
    );
    const [stored] = await owner.database.select({ id: listing.table.id }).from(listing.table);
    const { id } = present(stored, "the listing");
    const changed = await refusal(Published.push(owner, [listing], spaceId));
    const kept = await read();

    // push it as the first row of an emptied universe
    await universe.database.transaction((transaction) =>
        transaction.log.asReplica(() => transaction.delete(listing.table).execute()),
    );
    const created = await refusal(Published.push(owner, [listing], spaceId));

    // expect both refused, and the published listing kept
    const denied = [
        "FORBIDDEN",
        "ROW_OUTSIDE_SCOPE_DENIED",
        `listing '${id}' is forbidden: scope '${spaceId}' cannot write it for another owner`,
    ];
    expect({ first, changed, kept, created, last: await read() }).toEqual({
        first: [{ publisher: spaceId, title: "Home" }],
        changed: denied,
        kept: first,
        created: denied,
        last: [],
    });
});

test("publish a row once its names are claimed", async () => {
    // write a brand in the space, whose names are not at the universe yet
    const { world, owner, universe, simulation } = await openPublishing();
    const id = await createBrand(owner, world, "Acme");
    const early = await refusal(Published.push(owner, [brand], spaceId));

    // run the space's loop, which keeps the brand while its names are missing
    const tasks = new TaskGroup();
    tasks.run((signal) => owner.run(signal));
    await simulation.idle();
    const before = await brandTitles(universe);

    // claim the names, and wait for the loop to publish the brand by itself
    await claimBrand(universe, world, { id, scope: spaceId, publisherId: spaceId, title: "Acme" });
    await simulation.until(async () => (await brandTitles(universe)).length > 0, 60_000);
    await tasks.close();

    // expect a failure for now, then the published brand
    expect({ early, before, after: await brandTitles(universe) }).toEqual({
        early: [
            "SERVICE_UNAVAILABLE",
            "CLAIM_UNAVAILABLE",
            "claim of 'Acme' is unavailable: not written yet",
        ],
        before: [],
        after: ["Acme"],
    });
});

test("refuse a row whose names another object or owner claims", async () => {
    // claim a brand's identifier for another space, then its title for another brand
    const answers = await Promise.all(
        (["id", "title"] as const).map(async (name) => {
            const { world, owner, universe } = await openPublishing();
            const id = await createBrand(owner, world, "Acme");
            const claimed =
                name === "id"
                    ? { id, scope: otherSpaceId, publisherId: otherSpaceId, title: "Other" }
                    : {
                          id: Identifier.create("brand", world),
                          scope: spaceId,
                          publisherId: spaceId,
                          title: "Acme",
                      };
            await claimBrand(universe, world, claimed);

            return {
                id,
                failure: await refusal(Published.push(owner, [brand], spaceId)),
                titles: await brandTitles(universe),
            };
        }),
    );

    // expect both refused for good, and nothing published
    const ids = answers.map(({ id }) => id);
    expect(answers).toEqual(
        [ids[0], "Acme"].map((name, position) => ({
            id: ids[position],
            failure: ["CONFLICT", "NAME_EXISTS", `name '${name}' already exists`],
            titles: [],
        })),
    );
});

/** Create a brand in the space as frank, without a claim of its names. */
async function createBrand(owner: ObjectStore, world: Environment, title: string): Promise<string> {
    const publisher = { scope: Scope.universe.id, id: spaceId };
    const context = userContext(users.frank, spaceId, { environment: world });
    const [created] = await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [brand.call("create", { spaceId, publisher, title })],
    });

    return schema.looseObject({ id: schema.string() }).parse(created).id;
}

/** Quote a note in an excerpt as frank. */
async function quote(
    world: Environment,
    owner: ObjectStore,
    title: string,
    id: string,
): Promise<void> {
    const context = userContext(users.frank, spaceId, { environment: world });
    await owner.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [excerpt.call("create", { spaceId, title, note: { scope: spaceId, id } })],
    });
}

/** Read the titles of the notes and excerpts at the universe. */
async function publishedTitles(universe: ObjectStore) {
    const notes = await universe.database.select({ title: note.table.title }).from(note.table);
    const excerpts = await universe.database
        .select({ title: excerpt.table.title })
        .from(excerpt.table);

    return {
        notes: notes.map((row) => row.title),
        excerpts: excerpts.map((row) => row.title),
    };
}

/** Read the titles of the brands at the universe. */
async function brandTitles(universe: ObjectStore): Promise<string[]> {
    const rows = await universe.database.select({ title: brand.table.title }).from(brand.table);

    return rows.map((row) => row.title);
}

/** Claim a brand's names at the universe. */
async function claimBrand(
    universe: ObjectStore,
    world: Environment,
    row: {
        readonly id: string;
        readonly scope: string;
        readonly publisherId: string;
        readonly title: string;
    },
): Promise<void> {
    const object = Claimant.object(brand, row);
    const claimant = await Claimant.of(brand, object, row, universe.database.snapshot());
    await universe.database.transaction((transaction) =>
        Claim.replace(transaction, claimant, world),
    );
}

/** Answer the message validating a type throws. */
function refused(object: ObjectType): string {
    try {
        object.requireValid();
    } catch (error) {
        return error instanceof TypeError ? error.message : "not a type error";
    }

    return "valid";
}

/** Create, update and delete the space's notes as frank, answering their identifiers. */
function noteClient(world: Environment, owner: ObjectStore) {
    const context = userContext(users.frank, spaceId, { environment: world });
    const mutate = async (call: Call) => {
        const [written] = await owner.mutate(context.access(), {
            id: RequestId.create(world),
            calls: [call],
        });

        return written;
    };

    return {
        create: async (title: string, visibility: "shared" | "private") => {
            const created = await mutate(
                note.call("create", { spaceId, title, body: "secret", visibility }),
            );

            return schema.looseObject({ id: schema.string() }).parse(created).id;
        },
        update: (id: string, changed: { title?: string; visibility?: "shared" | "private" }) =>
            mutate(note.call("update", { ...note.target({ scope: spaceId, id }), ...changed })),
        delete: (id: string) => mutate(note.call("delete", note.target({ scope: spaceId, id }))),
    };
}

/** Open another space's store following some published types from the universe. */
async function openReader(
    world: Environment,
    universe: ObjectStore,
    follows: readonly ObjectType[],
): Promise<ObjectStore> {
    // store the followed types in the other space's database
    const database = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [...follows], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => database.close());
    await new TestAccess(database.database, world).replicateScope(
        space.reference(Scope.universe.id, otherSpaceId),
        space.policy,
    );
    const reader = await ObjectStore.memory(space.reference(Scope.universe.id, otherSpaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(otherSpaceId),
        servers: serversOf([space], { follows: [...follows] }),
        remote: universe.asRemote(Caller.of(spacePrincipal(otherSpaceId))),
        callKey: testCallKey,
        events: await testEvents(database.database, world),
        origin: { package: note.package },
    });

    // sync the reader's replicas while the test runs
    const syncing = new AbortController();
    const loop = new ControlLoop(database.database, [reader.syncing()]);
    const tasks = new TaskGroup(syncing.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        syncing.abort();
        await tasks.join();
    });

    return reader;
}

/** Follow some queries at the universe as a user through a reader, answering the first titles. */
async function relayedTitles(
    reader: ObjectStore,
    world: Environment,
    user: Identifier<"user">,
    queries: Record<string, ObjectQueryInput>,
): Promise<unknown[]> {
    // follow the queries as the user
    const subject = principal.user.reference(Scope.universe.id, user);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = reader.source.relay(
        {
            ...reader.source.durablePublication.subscription({
                name: "durable",
                scope: Scope.universe.id,
                target: subject.id,
                parameters: { queries },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(subject, undefined, { signal: following.signal, environment: world }),
    );

    // collect the titles up to the first complete page
    const titles: unknown[] = [];
    for await (const page of pages) {
        titles.push(...page.changes.map((change) => change.row["title"]));
        if (page.complete) {
            break;
        }
    }

    return titles;
}

/** Open the space storing the notes and the universe following them, the space publishing to it. */
async function openPublishing(): Promise<{
    readonly world: Environment;
    readonly owner: ObjectStore;
    readonly universe: ObjectStore;
    readonly simulation: Simulation;
}> {
    // store the notes in the space, and follow them at the universe
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const owned = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [
                    objectPackage,
                    {
                        objects: { note, scribble, excerpt, star, listing, brand, claim },
                        tables: [],
                    },
                ],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    const followed = await TestDatabase.create(
        defineDatabase({
            name: "universe",
            ...tablesOf({
                packages: [objectPackage, { objects: { badge, claim }, tables: [] }],
                follows: [note, excerpt, star, listing, brand],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([owned.close(), followed.close()]);
    });
    await openSpace(owned.database, world, spaceId);
    await openSpace(followed.database, world, spaceId);

    // serve the universe, then the space publishing to it, which keeps its claims to itself
    const universe = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: Scope.universe,
        partitions: [Scope.universe.id],
        servers: serversOf([space, badge], { follows: [note, excerpt, star, listing, brand] }),
        directory: { claim },
        callKey: testCallKey,
        events: await testEvents(followed.database, world),
        origin: { package: space.package },
    });
    const owner = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([note, scribble, excerpt, star, listing, brand]),
        directory: { claim },
        remote: universe.asRemote(Caller.of(spacePrincipal(spaceId))),
        callKey: testCallKey,
        events: await testEvents(owned.database, world),
        origin: { package: note.package },
    });

    return { world, owner, universe, simulation };
}
