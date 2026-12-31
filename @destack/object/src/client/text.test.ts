import { worldTelemetry } from "../test/world.ts";
import { relationship } from "../access/relationship.ts";
import {
    testSimulation,
    testIdentity,
    testEvents,
    serversOf,
    TestObjectStore,
} from "../test/index.ts";
import { users, userContext } from "../../tests/fixture/user.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { principal, relation, union } from "@destack/access";
import { defineDatabase, eq } from "@destack/db";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { PackageVersion } from "@destack/package";
import { definePackage } from "@destack/object";
import { RequestId, Scope } from "@destack/sync";
import { textChunkRuns } from "../text/table.ts";
import { ObjectRemote, TextDocument } from "./index.ts";
import { ObjectConnectionState } from "../replica/index.ts";
import { Observable } from "./observable.ts";
import { DeviceReplica } from "../device/index.ts";
import {
    textChunkTable,
    CHUNK_CHARACTERS,
    Chunk,
    defineObject,
    field,
    RICH_TEXT,
    TextSequence,
    type TextEdit,
    textNodeTable,
    TextSpan,
    TextSchema,
    TextType,
    type TextMark,
    tablesOf,
    shareable,
} from "../index.ts";
import { defineServer } from "../server/index.ts";
import { user } from "../../tests/fixture/schema.ts";
import { holdRemote } from "../../tests/fixture/browser.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { testCallKey } from "@destack/object/test";
import { nth, present, schema, type Identifier } from "@destack/schema";
import { Environment, TaskGroup } from "@destack/environment";
import { DEFAULT_PAGE_LIMIT } from "../method/page.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { testLocal } from "../test/server.ts";

/** The space with the documents. */
const spaceId = "space-01996ab0-0000-7000-8000-000000000014";

/** Documents their owner and editors write together. */
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field
                .string()
                .default("")
                .labeled(t.context("label")`title`),
            body: field.text(RICH_TEXT),
            summary: field.text(),
        },
        access: {
            relations: { editor: { subjects: [user] }, viewer: { subjects: [user] } },
            permissions: {
                read: union(relation("owner"), relation("editor"), relation("viewer")),
                write: union(relation("owner"), relation("editor")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "read" }),
        update: method.update(),
    }),
);

/** The documents package. */
const documentsPackage = definePackage({
    ...testIdentity,
    objects: [document, relationship],
});

/** The database of one space's documents. */
const documentsDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { document }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

/** Serve a space's documents to bearer-identified users. */
async function serveDocuments(world: Environment) {
    // store the space's documents
    const storage = await TestDatabase.create(documentsDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // authenticate each request as the user its bearer credential identifies
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(documentsPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(documentsPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const connection = (name: Identifier<"user">) => served.as(name).connect(documentsPackage);
    const connect = (name: Identifier<"user">) => served.as(name).client(documentsPackage);

    return { connect, connection, database };
}

/** Open a user's client of the space on a new local database, following every document. */
async function openClient(
    world: Environment,
    name: Identifier<"user">,
    remote: ObjectRemote,
    options: { readonly log?: "persistent" | "session" } = {},
) {
    // create the local database and follow the documents
    const tables = DeviceReplica.tables({ document });
    let database: DatabaseConnection;
    // open a session-logged WASM SQLite database as browser workers do
    if (options.log === "session") {
        const opened = connectWasmSqlite(await WasmClient.memory(world), tables, {
            name: `session-${name}`,
            log: "session",
            environment: world,
        });
        onTestFinished(() => opened.close());
        database = opened;
    }
    // open a file-backed SQLite database
    else {
        const storage = await TestDatabase.create(tables, {
            environment: world,
            dialect: "sqlite",
            storage: "file",
        });
        onTestFinished(() => storage.close());
        database = storage.database;
    }
    await DeviceReplica.migrate(database, spaceId, { document });
    const client = await DeviceReplica.open({
        environment: world,
        database,
        objects: { document },
        scope: spaceId,
        caller: principal.user.reference("universe", name),
        remote,
    });
    const live = client.document.findMany().subscribe();

    // push and follow until the test finishes, reading the world's captured failures
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });

    return {
        client,
        live,
        get errors() {
            return worldTelemetry(world).exceptions();
        },
    };
}

/** Read each chunk's field, position and characters, in position order. */
async function chunks(database: DatabaseConnection) {
    const rows = await database.select().from(textChunkTable);

    return rows
        .toSorted((left, right) => (left.position < right.position ? -1 : 1))
        .map((row) => ({
            id: row.id,
            runs: JSON.stringify(row.runs),
            characters: new TextSequence(row.runs).runs
                .map((piece) =>
                    "text" in piece && typeof piece.text === "string" ? piece.text.length : 0,
                )
                .reduce((sum, count) => sum + count, 0),
        }));
}

/** Write the digits cycling through a length. */
function digits(length: number, offset = 0): string {
    return Array.from({ length }, (_, index) => String((index + offset) % 10)).join("");
}

test("move text across chunks and back", async () => {
    // type a text of eight chunks
    const world = testSimulation().environment("test");
    const { connect: connectAs, database } = await serveDocuments(world);
    const alice = connectAs(users.alice);
    const created = await alice.document.create({ spaceId, title: "Plan" });
    let mirror = new TextSequence();
    const edit = async (edits: TextEdit[]) => {
        mirror = edits.reduce((text, each) => text.apply(each), mirror);

        return alice.document.edit({ spaceId, id: created.id, field: "body", edits });
    };
    await edit([{ insert: digits(3000), run: "alice", start: 0 }]);

    // move the end to the start across a chunk start, then a range into the middle
    const moves: TextEdit[] = [
        { move: mirror.slice(2600, 3000) },
        { move: mirror.slice(100, 900), after: { run: "alice", offset: 2000 } },
    ];
    const undo: TextEdit[][] = [];
    for (const move of moves) {
        const { inverse } = await edit([move]);
        undo.unshift(inverse);
    }
    const moved = mirror.text();

    // move back by each inverse
    for (const inverse of undo) {
        await edit(inverse);
    }

    // check each character appears once, chunks stay in bounds, and the server matches the mirror
    const read = async () => {
        const rows = await chunks(database);
        const spans = (await alice.document.get({ scope: spaceId, id: created.id })).body;

        return {
            text: spans.map((span) => ("text" in span ? span.text : "")).join(""),
            characters: rows.reduce((sum, row) => sum + row.characters, 0),
            isBounded: rows.every((row) => row.characters <= CHUNK_CHARACTERS),
        };
    };
    expect([moved.slice(0, 400), moved.length, await read()]).toEqual([
        digits(400, 2600),
        3000,
        { text: digits(3000), characters: 3000, isBounded: true },
    ]);
});

test("edit through chunk splits", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect: connectAs, database } = await serveDocuments(world);
    const alice = connectAs(users.alice);
    const bob = connectAs(users.bob);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
    });
    expect(created.body).toEqual([]);

    // edit through a mirror sequence, one call per change
    let mirror = new TextSequence();
    let clock = 0;
    const edit = async (from: number, to: number, insert: string) => {
        const edits = mirror.change({ from, to, insert }, { run: "alice", offset: clock });
        clock += insert.length;
        for (const each of edits) {
            mirror = mirror.apply(each);
        }

        return alice.document.edit({
            spaceId,
            id: created.id,
            field: "body",
            edits,
        });
    };

    // type past one chunk and paste into the middle, splitting evenly
    await edit(0, 0, digits(3000));
    expect((await chunks(database)).map((row) => row.characters)).toEqual(
        Array.from({ length: 8 }, () => 375),
    );
    await edit(1000, 1000, digits(5000, 3));
    expect((await chunks(database)).map((row) => row.characters)).toEqual([
        375,
        375,
        ...Array.from({ length: 13 }, () => 384),
        383,
        ...Array.from({ length: 5 }, () => 375),
    ]);
    expect((await chunks(database)).every((row) => row.characters <= CHUNK_CHARACTERS)).toBe(true);

    // delete across chunks, rewriting only the chunks it touches
    const before = await chunks(database);
    const deleted = await edit(3000, 3400, "");
    const after = await chunks(database);
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
    expect(
        after.flatMap((row, index) => (row.runs === nth(before, index).runs ? [] : [index])),
    ).toEqual([7, 8]);

    // read the text assembled through get and list
    const text = mirror.text();
    expect(text.length).toBe(8000 - 400);
    expect(
        TextSpan.plain((await alice.document.get({ scope: spaceId, id: created.id })).body),
    ).toBe(text);
    expect(
        (await alice.document.findMany({ scope: spaceId })).map((item) =>
            TextSpan.plain(item.body),
        ),
    ).toEqual([text]);

    // undo the deletion exactly through its inverse
    const undone = await alice.document.edit({
        spaceId,
        id: created.id,
        field: "body",
        edits: deleted.inverse,
    });
    expect(
        TextSpan.plain((await alice.document.get({ scope: spaceId, id: created.id })).body),
    ).toBe(digits(1000) + digits(5000, 3) + digits(2000, 1000));

    // redo the deletion through the undo's inverse
    await alice.document.edit({
        spaceId,
        id: created.id,
        field: "body",
        edits: undone.inverse,
    });
    expect(
        TextSpan.plain((await alice.document.get({ scope: spaceId, id: created.id })).body),
    ).toBe(text);

    // refuse text in a plain update, and an edit referring to a missing element
    const replaced = {
        spaceId,
        id: created.id,
        body: "replaced",
    };
    const plain = await refusal(alice.document.update(replaced));
    expect(plain).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        'invalid input: unrecognized key: "body"',
    ]);
    expect(
        await refusal(
            alice.document.edit({
                spaceId,
                id: created.id,
                field: "body",
                edits: [
                    {
                        insert: "x",
                        run: "alice.99",
                        start: 0,
                        after: { run: "nobody.1", offset: 0 },
                    },
                ],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "ELEMENT_INVALID",
        "element 'nobody.1' at offset 0 is invalid: missing chunk",
    ]);

    // refuse a run the text already contains anywhere
    expect(
        await refusal(
            alice.document.edit({
                spaceId,
                id: created.id,
                field: "body",
                edits: [{ insert: "x", run: "alice", start: 0 }],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "RUN_INVALID",
        "run 'alice' is invalid: 'body' already has its elements from 0",
    ]);

    // report which elements the text contains, deleted ones included
    const owner = document.reference(spaceId, created.id);
    const contained = [
        await Chunk.contains(database.snapshot(), owner, "body", [{ run: "alice", offset: 2999 }]),
        await Chunk.contains(database.snapshot(), owner, "body", [
            { run: "alice", offset: 3000 },
            { run: "alice", offset: 7999 },
        ]),
        await Chunk.contains(database.snapshot(), owner, "body", [{ run: "alice", offset: 8000 }]),
    ];
    expect(contained).toEqual([true, true, false]);

    // hide the text from a caller without read, and show it once shared
    const listed = async () =>
        (await bob.document.findMany({ scope: spaceId })).map((item) => TextSpan.plain(item.body));
    expect(await listed()).toEqual([]);
    await alice.relationship.create({
        object: document.reference(spaceId, created.id),
        relation: "editor",
        subject: principal.user.reference("universe", users.bob),
    });
    expect(await listed()).toEqual([text]);
});

test("converge predicted edits", async () => {
    // run in a world of its own, moving its time while the work waits
    const simulation = testSimulation();
    const world = simulation.environment("test");
    await (async () => {
        const { connect, connection } = await serveDocuments(world);
        const alice = await openClient(world, users.alice, connection(users.alice));
        const bob = await openClient(world, users.bob, connection(users.bob));
        const carol = await openClient(world, users.carol, connection(users.carol));

        // create a shared document with a first line
        const created = alice.client.document.create({ title: "Plan" });
        const { id } = await created.predicted;
        await created;
        const base = new TextSequence().change(
            { from: 0, to: 0, insert: "hello world" },
            { run: "alice", offset: 0 },
        );
        await alice.client.document.edit({ id, field: "body", edits: base });
        await connect(users.alice).relationship.create({
            object: document.reference(spaceId, id),
            relation: "editor",
            subject: principal.user.reference("universe", users.bob),
        });
        await expect.poll(() => body(bob.live)).toEqual(["hello world"]);

        // predict one edit on each client at once and see each locally first
        const replica = base.reduce((sequence, each) => sequence.apply(each), new TextSequence());
        const shout = replica.change(
            { from: 0, to: 5, insert: "HELLO" },
            { run: "alice", offset: 11 },
        );
        const exclaim = replica.change(
            { from: 11, to: 11, insert: "!" },
            { run: "bob", offset: 0 },
        );
        const shouted = alice.client.document.edit({ id, field: "body", edits: shout });
        const exclaimed = bob.client.document.edit({ id, field: "body", edits: exclaim });
        await Promise.all([shouted.predicted, exclaimed.predicted]);
        expect([await body(alice.live), await body(bob.live)]).toEqual([
            ["HELLO world"],
            ["hello world!"],
        ]);

        // converge both replicas once both edits arrive at the server
        await Promise.all([shouted, exclaimed]);
        await expect.poll(() => body(alice.live)).toEqual(["HELLO world!"]);
        await expect.poll(() => body(bob.live)).toEqual(["HELLO world!"]);

        // undo alice's edit exactly, leaving bob's
        await alice.client.$undoStack.undo();
        await expect.poll(() => body(bob.live)).toEqual(["hello world!"]);
        expect(await body(alice.live)).toEqual(["hello world!"]);

        // store no chunks for a caller without read
        await carol.live.ready;
        const stored = await carol.client.$database.select().from(textChunkTable);
        expect([await body(carol.live), stored]).toEqual([[], []]);
        expect([alice.errors, bob.errors, carol.errors]).toEqual([[], [], []]);
    })();
});

test("open the text a replica holds offline", async () => {
    // open a replica that never reaches its home, and predict a document with a body
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(DeviceReplica.tables({ document }), {
        environment: world,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { document });
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects: { document },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => client.$close());
    const { id } = await client.document.create({ title: "Plan", body: [{ text: "Apples" }] })
        .predicted;

    // settle once offline, holding the predicted text
    const text = client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    expect(text.read().read().text()).toBe("Apples");
});

test("open the text a replica holds before its home answers", async () => {
    // open a replica whose home is online and never answers, and predict a document with a body
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(DeviceReplica.tables({ document }), {
        environment: world,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { document });
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects: { document },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: {
            ...ObjectRemote.unanswered(),
            connection: new Observable(ObjectConnectionState.online),
        },
    });
    onTestFinished(() => client.$close());
    const { id } = await client.document.create({ title: "Plan", body: [{ text: "Apples" }] })
        .predicted;

    // open on the predicted text
    const text = client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    expect(text.read().read().text()).toBe("Apples");
});

test.for([
    { name: "with the edit sent at once", held: ["stream"] as const },
    { name: "with the edit sent afterwards", held: ["stream", "push"] as const },
])("type before the home answers, $name", async ({ held }) => {
    // store a document alice's device has, which bob may edit
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connect, connection } = await serveDocuments(world);
    const storage = await TestDatabase.create(DeviceReplica.tables({ document }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { document });
    const open = async (remote: ObjectRemote) => {
        const client = await DeviceReplica.open({
            environment: world,
            database: storage.database,
            objects: { document },
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote,
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$run(signal));

        return {
            client,
            close: async () => {
                await tasks.close();
                await client.$close();
            },
        };
    };
    const first = await open(connection(users.alice));
    const listed = first.client.document.findMany().subscribe();
    const created = first.client.document.create({ title: "Plan", body: [{ text: "hello" }] });
    const { id } = await created.predicted;
    await created;
    await listed.ready;
    const before = first.client.$text(document, id, "body");
    await before.ready;
    await before.close();
    await connect(users.alice).relationship.create({
        object: document.reference(spaceId, id),
        relation: "editor",
        subject: principal.user.reference("universe", users.bob),
    });
    await listed.close();
    await first.close();

    // let bob write at the end while alice's device is away
    const bob = await openClient(world, users.bob, connection(users.bob));
    await bob.live.ready;
    const other = bob.client.$text(document, id, "body");
    onTestFinished(() => other.close());
    await other.ready;
    await other.edit((transaction) => transaction.change({ from: 5, to: 5, insert: " bob" }));

    // open the device's text before the home answers, and type at its start
    const answer = Promise.withResolvers<void>();
    const second = await open(holdRemote(connection(users.alice), answer.promise, new Set(held)));
    onTestFinished(() => second.close());
    const text = second.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    const opened = text.read().read().text();
    const typed = text.edit((transaction) =>
        transaction.change({ from: 0, to: 0, insert: "alice " }),
    );
    await typed.predicted;
    const predicted = text.read().read().text();

    // let the home answer, and expect each writer's text once on both devices
    answer.resolve();
    await typed;
    await expect.poll(() => text.read().read().text()).toBe("alice hello bob");
    await expect.poll(() => other.read().read().text()).toBe("alice hello bob");
    expect([opened, predicted]).toEqual(["hello", "alice hello"]);
});

/** Open alice's device over a home whose stream the test holds, and bob's beside it. */
async function openHeld() {
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connect, connection } = await serveDocuments(world);
    const held = new Set<"stream" | "push">();
    const answer = Promise.withResolvers<void>();
    const remote = holdRemote(connection(users.alice), answer.promise, held);
    const alice = await openClient(world, users.alice, remote);
    const bob = await openClient(world, users.bob, connection(users.bob));

    // let go of alice's documents, whose bodies her device would follow
    await alice.live.ready;
    await alice.live.close();
    await simulation.sleep(600_000);

    // create a document of alice, which bob may edit once shared
    const create = async (written = "") => {
        const created = alice.client.document.create({
            title: "Plan",
            ...(written === "" ? {} : { body: [{ text: written }] }),
        });
        const { id } = await created.predicted;

        return { id, created };
    };
    const share = async (id: Identifier<"document">) => {
        await connect(users.alice).relationship.create({
            object: document.reference(spaceId, id),
            relation: "editor",
            subject: principal.user.reference("universe", users.bob),
        });
        const text = bob.client.$text(document, id, "body");
        onTestFinished(() => text.close());
        await text.ready;
        await expect.poll(() => body(bob.live)).toEqual([""]);

        return text;
    };

    // open its body, reading whether it is ready within a second
    const open = async (id: string) => {
        const text = alice.client.$text(document, id, "body");
        onTestFinished(() => text.close());
        const isReady = await Promise.race([
            text.ready.then(() => true),
            simulation.sleep(1000).then(() => false),
        ]);

        return { text, isReady };
    };

    return { simulation, alice, held, answer, create, share, open };
}

test("open the text of a document created here at once", async () => {
    // hold the home's answers, then create a document and open its body
    const { held, answer, create, open } = await openHeld();
    held.add("push").add("stream");
    const { id } = await create();
    const { text, isReady } = await open(id);
    const typed = text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "a" }));
    await typed.predicted;

    // let the home answer, keeping what alice typed
    answer.resolve();
    await typed;
    expect([isReady, text.read().read().text()]).toEqual([true, "a"]);
});

test("wait for the home once it answered about a document created here", async () => {
    // open the body once, and let the device drop it
    const { simulation, held, answer, create, share, open } = await openHeld();
    const { id, created } = await create();
    await created;
    const first = await open(id);
    await expect.poll(() => first.isReady).toBe(true);
    const theirs = await share(id);
    await first.text.close();
    await simulation.sleep(600_000);
    await theirs.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "bob" }));

    // open it again while the home is held
    held.add("stream");
    const { text, isReady } = await open(id);
    answer.resolve();
    await text.ready;

    expect([isReady, text.read().read().text()]).toEqual([false, "bob"]);
});

test("wait for the home once the device let go of a body it created", async () => {
    // create a document with a body, and let the home take it
    const { held, answer, create, open } = await openHeld();
    const { id, created } = await create("Apples");
    await created;

    // open the body while the home is held
    held.add("stream");
    const { text, isReady } = await open(id);
    answer.resolve();
    await text.ready;

    expect([isReady, text.read().read().text()]).toEqual([false, "Apples"]);
});

test("move text from a title to a body as one change", async () => {
    // open a document of alice, which bob reads
    const world = testSimulation().environment("test");
    const { connect, connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const bob = await openClient(world, users.bob, connection(users.bob));
    const created = alice.client.document.create({ title: "Hello world" });
    const { id } = await created.predicted;
    await created;
    await connect(users.alice).relationship.create({
        object: document.reference(spaceId, id),
        relation: "viewer",
        subject: principal.user.reference("universe", users.bob),
    });
    const read = async (client: typeof alice.client, text: TextDocument) => {
        const { title } = await client.document.get(document.reference(spaceId, id));

        return [title, text.read().read().text()];
    };
    const move = (text: TextDocument) =>
        text.edit(
            (transaction) => transaction.change({ from: 0, to: 0, insert: "world" }),
            (calls) => text.send([document.call("update", { id, title: "Hello " }), ...calls]),
        );

    // move the word, then undo and redo it, each in one step
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    await move(text);
    const moved = await read(alice.client, text);
    await alice.client.$undoStack.undo();
    const undone = await read(alice.client, text);
    await alice.client.$undoStack.redo();
    const redone = await read(alice.client, text);

    expect({ moved, undone, redone }).toEqual({
        moved: ["Hello ", "world"],
        undone: ["Hello world", ""],
        redone: ["Hello ", "world"],
    });

    // store what was typed before the move in an undo step of its own
    await alice.client.$undoStack.undo();
    const typed = text.send([document.call("update", { id, title: "Hello world!" })]);
    await Promise.all([typed, move(text)]);
    const both = await read(alice.client, text);
    await alice.client.$undoStack.undo();
    const kept = await read(alice.client, text);

    expect({ both, kept }).toEqual({ both: ["Hello ", "world"], kept: ["Hello world!", ""] });

    // put both back where the home refuses the change
    await alice.client.$undoStack.undo();
    const theirs = bob.client.$text(document, id, "body");
    onTestFinished(() => theirs.close());
    await theirs.ready;
    await expect.poll(() => read(bob.client, theirs)).toEqual(["Hello world", ""]);
    const refused = await refusal(move(theirs));

    expect({ refused, back: await read(bob.client, theirs) }).toEqual({
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'document.write' is forbidden: user 'universe/${users.bob}' cannot write document '${spaceId}/${id}'`,
        ],
        back: ["Hello world", ""],
    });
    expect(alice.errors).toEqual([]);
});

test("type after a refused edit", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect, connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const bob = await openClient(world, users.bob, connection(users.bob));
    const share = (granted: "viewer" | "editor") =>
        connect(users.alice).relationship.create({
            object: document.reference(spaceId, id),
            relation: granted,
            subject: principal.user.reference("universe", users.bob),
        });

    // share a document with bob for reading only, and follow its body on his client
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    await share("viewer");
    await expect.poll(() => body(bob.live)).toEqual([""]);
    const text = bob.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // type while bob may only read, then again once he may edit
    const refused = await refusal(
        text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "no" })),
    );
    await share("editor");
    await text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "yes" }));
    await expect.poll(() => body(alice.live)).toEqual(["yes"]);
    expect({ refused, text: text.read().read().text() }).toEqual({
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'document.write' is forbidden: user 'universe/${users.bob}' cannot write document '${spaceId}/${id}'`,
        ],
        text: "yes",
    });
});

test("retain a refused edit once the text ends", async () => {
    // follow a document that bob may only read
    const world = testSimulation().environment("test");
    const { connect, connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const bob = await openClient(world, users.bob, connection(users.bob));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    await connect(users.alice).relationship.create({
        object: document.reference(spaceId, id),
        relation: "viewer",
        subject: principal.user.reference("universe", users.bob),
    });
    await expect.poll(() => body(bob.live)).toEqual([""]);
    const ending = new AbortController();
    Object.defineProperty(bob.client, "$end", { value: ending.signal });
    const text = bob.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // end the text while an edit is sent
    const edited = text.edit((transaction) =>
        transaction.change({ from: 0, to: 0, insert: "typed" }),
    );
    const reason = new Error("a later page leads");
    ending.abort(reason);
    const [failure] = await refusal(edited);
    const later = () =>
        text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "more" }));
    expect(later).toThrow(reason);
    expect([failure, text.read().read().text()]).toEqual(["FORBIDDEN", "typed"]);
});

test("type twice into an empty body before the first edit settles", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));

    // follow the empty body of a new document
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // type twice, the second while the first is still pending
    const first = text.edit((transaction) =>
        transaction.change({ from: 0, to: 0, insert: "hello" }),
    );
    const second = text.edit((transaction) =>
        transaction.change({ from: 5, to: 5, insert: " world" }),
    );
    await Promise.all([first, second]);

    // converge on both words, failing nowhere
    await expect.poll(() => body(alice.live)).toEqual(["hello world"]);
    expect({ text: text.read().read().text(), errors: alice.errors }).toEqual({
        text: "hello world",
        errors: [],
    });
});

test("type twice into an empty body and watch live queries on a session-logged replica", async () => {
    // run in a world of its own with a session-logged WASM replica
    const world = testSimulation().environment("test");
    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice), {
        log: "session",
    });

    // watch live document updates through the session log on create
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await expect
        .poll(async () => (await alice.live.read()).map((row) => row.title))
        .toEqual(["Plan"]);
    await created;

    // type twice into the empty body before the first edit settles
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    const first = text.edit((transaction) =>
        transaction.change({ from: 0, to: 0, insert: "hello" }),
    );
    const second = text.edit((transaction) =>
        transaction.change({ from: 5, to: 5, insert: " world" }),
    );
    await Promise.all([first, second]);

    // converge on both words with live query updates and no failures
    await expect.poll(() => body(alice.live)).toEqual(["hello world"]);
    expect({ text: text.read().read().text(), errors: alice.errors }).toEqual({
        text: "hello world",
        errors: [],
    });
});

test("type by offsets", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect, connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const bob = await openClient(world, users.bob, connection(users.bob));

    // create a document shared with bob and follow its body as a sequence
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    await connect(users.alice).relationship.create({
        object: document.reference(spaceId, id),
        relation: "editor",
        subject: principal.user.reference("universe", users.bob),
    });
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // type key by key without waiting, reading each change at once
    const typed = "Hello world"
        .split("")
        .map((key, offset) =>
            text.edit((transaction) =>
                transaction.change({ from: offset, to: offset, insert: key }),
            ),
        );
    const local = text.read().read();

    // converge bob's replica and keep the typing in one run
    await Promise.all(typed.map((submission) => submission));
    await expect.poll(() => body(bob.live)).toEqual(["Hello world"]);
    const runs = text.read().read().runs.length;
    expect([local.text(), runs, alice.errors, bob.errors]).toEqual(["Hello world", 1, [], []]);
});

test("read an earlier version and restore it", async () => {
    // isolate the world: alice writes a document that bob also edits
    const world = testSimulation().environment("test");
    const { connect, connection, database } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const bob = await openClient(world, users.bob, connection(users.bob));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    await connect(users.alice).relationship.create({
        object: document.reference(spaceId, id),
        relation: "editor",
        subject: principal.user.reference("universe", users.bob),
    });
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // write a bold first version, then change it into a second
    await text.edit((transaction) => {
        transaction.change({ from: 0, to: 0, insert: "Ship the beta" });
        transaction.mark(9, 13, TextType.bold, true);
    });
    const first = await database.log.position();
    await text.edit((transaction) => {
        transaction.change({ from: 0, to: 4, insert: "Hold" });
        transaction.mark(9, 13, TextType.bold, null);
        transaction.change({ from: 13, to: 13, insert: " for now" });
    });

    // read the first version, then restore it in one edit that bob sees
    const earlier = await TextDocument.read(alice.client, document, id, "body", { at: first });
    await text.edit((transaction) => transaction.restore(earlier));
    await expect.poll(() => body(bob.live)).toEqual(["Ship the beta"]);
    expect({
        earlier: earlier.read().spans(TextSchema.of(...RICH_TEXT)),
        restored: text
            .read()
            .read()
            .spans(TextSchema.of(...RICH_TEXT)),
        errors: [alice.errors, bob.errors],
    }).toEqual({
        earlier: [{ text: "Ship the " }, { text: "beta", marks: { bold: true } }],
        restored: [{ text: "Ship the " }, { text: "beta", marks: { bold: true } }],
        errors: [[], []],
    });
});

test("read a long text at an earlier version", async () => {
    // serve a text of more chunks than a page lists
    const world = testSimulation().environment("test");
    const { connection, database } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const long = Array.from({ length: 200 }, (_, index) => `${index}: ${digits(1000)}\n`).join("");
    const { id } = await alice.client.document.create({ title: "Long", body: [{ text: long }] });
    const stored = await database.select().from(textChunkTable);
    expect(stored.length).toBeGreaterThan(DEFAULT_PAGE_LIMIT);

    // read all of it back
    const at = await database.log.position();
    const earlier = await TextDocument.read(alice.client, document, id, "body", { at });
    expect(earlier.read().text()).toBe(long);
});

test("undo typing in bursts", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    const type = async (keys: string) => {
        for (const key of keys) {
            const end = text.read().read().text().length;
            await text.edit((transaction) =>
                transaction.change({ from: end, to: end, insert: key }),
            ).predicted;
        }
    };
    const pause = () => simulation.jump(world.clock.now() + 1000);

    // type, pause, type, delete three characters, paste, type, close and type
    await type("Hello");
    await pause();
    await type(" world");
    for (let key = 0; key < 3; key += 1) {
        const end = text.read().read().text().length;
        await text.edit((transaction) => transaction.change({ from: end - 1, to: end, insert: "" }))
            .predicted;
    }
    await text.edit((transaction) => transaction.change({ from: 8, to: 8, insert: " there" }))
        .predicted;
    await type("!");
    await alice.client.$undoStack.close();
    await type("?");

    // undo each burst, then read the calls each undo ran
    const texts = ["Hello wo there!", "Hello wo there", "Hello wo", "Hello world", "Hello", ""];
    const Steps = schema.array(
        schema.union([
            schema.looseObject({ name: schema.literal("undo") }),
            schema.looseObject({
                name: schema.literal("edit"),
                input: schema.looseObject({ edits: schema.array(schema.unknown()) }),
            }),
        ]),
    );
    const undone = [];
    for (const expected of texts) {
        await alice.client.$undoStack.undo();
        await expect.poll(() => text.read().read().text()).toBe(expected);
        const entry = await alice.client.$undoStack.latest("undone");
        undone.push(
            Steps.parse(entry?.steps).map((each) =>
                each.name === "edit" ? each.input.edits.length : each.name,
            ),
        );
    }

    // undo each request of a burst in its own undo call, newest first
    expect(undone).toEqual([
        ["undo", 1],
        ["undo", 1],
        ["undo", 1],
        ["undo", 1],
        ["undo", 1, "undo", 1],
        ["undo", 1, "undo", 1],
    ]);
    expect(alice.errors).toEqual([]);
});

test("edit blocks by offsets", async () => {
    // follow a new document's body
    const world = testSimulation().environment("test");
    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // type two lines, split them with a paragraph, head the first, bold a word, embed a document
    await text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "Plan" }));
    await text.edit((transaction) => transaction.change({ from: 4, to: 4, insert: "Ship it" }));
    await text.edit((transaction) =>
        transaction.change({
            from: 4,
            to: 4,
            insert: { type: "paragraph", value: null, depth: 0 },
        }),
    );
    await text.edit((transaction) =>
        transaction.change({
            from: 0,
            to: 0,
            insert: { type: "heading", value: { level: 1, isToggle: false }, depth: 0 },
        }),
    );
    await text.edit((transaction) => transaction.mark(6, 10, TextType.bold, true));
    const embedded = {
        object: document.reference(spaceId, id),
        layout: null,
        width: null,
        align: "start",
    };
    await text.edit((transaction) =>
        transaction.change({
            from: 13,
            to: 13,
            insert: { type: "embed", value: embedded, depth: 0 },
        }),
    );

    // read the blocks without keys, as the server stores the text
    const allowed = present(document.fields.body.textSchema, "the body's text schema");
    const blocks = text.read().read().blocks(allowed);
    const shapes = blocks.map(({ type, value, spans }) => ({ type, value, spans }));

    expect([shapes, alice.errors]).toEqual([
        [
            { type: "heading", value: { level: 1, isToggle: false }, spans: [{ text: "Plan" }] },
            {
                type: "paragraph",
                value: null,
                spans: [{ text: "Ship", marks: { bold: true } }, { text: " it" }],
            },
            { type: "embed", value: embedded, spans: [] },
        ],
        [],
    ]);
});

test("resize an embedded object by setting its node", async () => {
    // embed a document in a document's body
    const world = testSimulation().environment("test");
    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    const embedded = {
        object: document.reference(spaceId, id),
        layout: null,
        width: null,
        align: "start",
    };
    await text.edit((transaction) =>
        transaction.change({
            from: 0,
            to: 0,
            insert: { type: "embed", value: embedded, depth: 0 },
        }),
    );

    // set it to half the text's width
    const resized = { ...embedded, width: 0.5 };
    await text.edit((transaction) =>
        transaction.set(0, { type: "embed", value: resized, depth: 0 }),
    );

    // read the one embed at its new width
    const allowed = present(document.fields.body.textSchema, "the body's text schema");
    const blocks = text.read().read().blocks(allowed);
    const shapes = blocks.map(({ type, value }) => ({ type, value }));
    expect([shapes, alice.errors]).toEqual([[{ type: "embed", value: resized }], []]);
});

test("format with marks and nodes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect: connectAs, database } = await serveDocuments(world);
    const alice = connectAs(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
    });
    const edit = (edits: TextEdit[], text: "body" | "summary" = "body") =>
        alice.document.edit({
            spaceId,
            id: created.id,
            field: text,
            edits,
        });
    const read = async () => (await alice.document.get({ scope: spaceId, id: created.id })).body;

    // type a line, then bold "hello", link "world", head it, and mention bob after it in one edit
    await edit([{ insert: "hello world", run: "alice.1", start: 0 }]);
    const line = new TextSequence().apply({ insert: "hello world", run: "alice.1", start: 0 });
    const bold: TextMark = {
        id: "mark.1",
        type: "bold",
        value: true,
        ...line.range(0, 5, TextType.bold.expand),
        order: null,
    };
    const href = { href: "https://destack.sh" };
    const link: TextMark = {
        id: "mark.2",
        type: "link",
        value: href,
        ...line.range(6, 11, TextType.link.expand),
        order: null,
    };
    const heading = { type: "heading", value: { level: 1, isToggle: false }, depth: 0 };
    const mention = { type: "mention", value: principal.user.reference("universe", users.bob) };
    const formatted = await edit([
        { mark: bold },
        { mark: link },
        { insert: heading, run: "alice.2", start: 0 },
        { insert: mention, run: "alice.3", start: 0, after: { run: "alice.1", offset: 10 } },
    ]);

    // read the spans, the marks ordered by the store, and the indexed mention
    const marks = async () =>
        (await database.select().from(textChunkTable)).flatMap((row) =>
            row.marks.map((mark) => [mark.id, mark.order]),
        );
    const references = async () =>
        (await database.select().from(textNodeTable))
            .filter((row) => row.type === "mention")
            .map((row) => [row.type, row.value, row.count]);
    expect([await read(), await marks(), await references()]).toEqual([
        [
            { node: heading },
            { text: "hello", marks: { bold: true } },
            { text: " " },
            { text: "world", marks: { link: href } },
            { node: mention },
        ],
        [
            ["mark.1", 1],
            ["mark.2", 2],
        ],
        [["mention", mention.value, 1]],
    ]);

    // undo the formatting exactly, dropping the marks and the mention's index row
    await edit(formatted.inverse);
    expect([await read(), await marks(), await references()]).toEqual([
        [{ text: "hello world" }],
        [],
        [],
    ]);

    // refuse a mark the body's schema lacks, and any node in the plain summary
    expect([
        await refusal(edit([{ mark: { ...bold, id: "mark.3", type: "highlight" } }])),
        await refusal(edit([{ insert: heading, run: "alice.4", start: 0 }], "summary")),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "TEXT_EDIT_INVALID",
            "text mark highlight is invalid: the field does not allow it",
        ],
        [
            "BAD_REQUEST",
            "TEXT_EDIT_INVALID",
            "text node heading is invalid: the field does not allow it",
        ],
    ]);
});

test("continue runs as one piece", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect: connectAs, database } = await serveDocuments(world);
    const alice = connectAs(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
    });
    const edit = (edits: TextEdit[]) =>
        alice.document.edit({
            spaceId,
            id: created.id,
            field: "body",
            edits,
        });

    // give another document pieces of the same run, one of them starting at 3
    const other = await alice.document.create({
        spaceId,
        title: "Notes",
    });
    await alice.document.edit({
        spaceId,
        id: other.id,
        field: "body",
        edits: [
            { insert: "abc", run: "alice.1", start: 0 },
            { insert: "d", run: "alice.1", start: 3 },
        ],
    });

    // type a word in three continued edits of one run
    await edit([{ insert: "he", run: "alice.1", start: 0 }]);
    await edit([{ insert: "ll", run: "alice.1", start: 2, after: { run: "alice.1", offset: 1 } }]);
    await edit([{ insert: "o", run: "alice.1", start: 4, after: { run: "alice.1", offset: 3 } }]);
    const runs = (
        await database.select().from(textChunkTable).where(eq(textChunkTable.parentId, created.id))
    ).flatMap((row) => row.runs);

    // refuse continuing past a gap, and repeating elements the run has
    expect({
        runs,
        gap: await refusal(
            edit([{ insert: "x", run: "alice.1", start: 7, after: { run: "alice.1", offset: 4 } }]),
        ),
        repeat: await refusal(
            edit([{ insert: "x", run: "alice.1", start: 3, after: { run: "alice.1", offset: 4 } }]),
        ),
    }).toEqual({
        runs: [{ run: "alice.1", start: 0, text: "hello" }],
        gap: [
            "BAD_REQUEST",
            "RUN_INVALID",
            "run 'alice.1' is invalid: continues at 7, inside an element",
        ],
        repeat: [
            "BAD_REQUEST",
            "RUN_INVALID",
            "run 'alice.1' is invalid: 'body' already has its elements from 3",
        ],
    });
});

test("keep marks through splits", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connect: connectAs, database } = await serveDocuments(world);
    const alice = connectAs(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
    });
    const edit = (edits: TextEdit[]) =>
        alice.document.edit({
            spaceId,
            id: created.id,
            field: "body",
            edits,
        });

    // type past one chunk and bold the last word
    const typed = `${digits(2995)} plan`;
    await edit([{ insert: typed, run: "alice.1", start: 0 }]);
    const line = new TextSequence().apply({ insert: typed, run: "alice.1", start: 0 });
    await edit([
        {
            mark: {
                id: "mark.1",
                type: "bold",
                value: true,
                ...line.range(2996, 3000, TextType.bold.expand),
                order: null,
            },
        },
    ]);

    // paste into the middle, splitting chunks again, and type after the bold word
    await edit([
        { insert: digits(3000), run: "alice.2", start: 0, after: { run: "alice.1", offset: 100 } },
    ]);
    await edit([
        { insert: "s!", run: "alice.3", start: 0, after: { run: "alice.1", offset: 2999 } },
    ]);
    // read the grown bold word and its one chunk
    const rows = await database.select().from(textChunkTable);
    const holders = rows.filter((row) => row.marks.length > 0);
    const read = (await alice.document.get({ scope: spaceId, id: created.id })).body;
    expect({
        chunks: rows.length > 2,
        last: read.at(-1),
        holders: holders.map((row) =>
            row.runs.some(
                (piece) =>
                    piece.run === "alice.1" &&
                    piece.start <= 2996 &&
                    2996 < piece.start + TextSequence.length(piece),
            ),
        ),
    }).toEqual({ chunks: true, last: { text: "plans!", marks: { bold: true } }, holders: [true] });
});

test("predict marks until ordered", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // type, then bold the first word, reading the prediction before the store confirms it
    await text.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "hello world" }));
    const marked = text.edit((transaction) => transaction.mark(0, 5, TextType.bold, true));
    const predicted = text
        .read()
        .read()
        .marks.map((mark) => mark.order);
    await marked;
    await expect
        .poll(() =>
            text
                .read()
                .read()
                .marks.map((mark) => mark.order),
        )
        .toEqual([1]);
    const spans = text
        .read()
        .read()
        .spans(present(document.fields.body.textSchema, "the body's text schema"));
    expect({ predicted, spans, errors: alice.errors }).toEqual({
        predicted: [null],
        spans: [{ text: "hello", marks: { bold: true } }, { text: " world" }],
        errors: [],
    });
});

test("move a line with its marks in their order", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({ title: "Plan" });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;

    // bold a line, unbold its middle word, then move the line under the next one
    await text.edit((transaction) =>
        transaction.change({ from: 0, to: 0, insert: "Book the train\nCall" }),
    );
    await text.edit((transaction) => transaction.mark(0, 14, TextType.bold, true));
    await text.edit((transaction) => transaction.mark(5, 8, TextType.bold, null));
    await expect
        .poll(() =>
            text
                .read()
                .read()
                .marks.map((mark) => mark.order),
        )
        .toEqual([1, 2]);
    await text.edit((transaction) => transaction.move(0, 15, 19));
    await expect
        .poll(() =>
            text
                .read()
                .read()
                .marks.map((mark) => mark.order),
        )
        .toEqual([1, 2]);
    const spans = text
        .read()
        .read()
        .spans(present(document.fields.body.textSchema, "the body's text schema"));

    expect({ spans, errors: alice.errors }).toEqual({
        spans: [
            { text: "Call" },
            { text: "Book ", marks: { bold: true } },
            { text: "the" },
            { text: " train", marks: { bold: true } },
            { text: "\n" },
        ],
        errors: [],
    });
});

/** Read the bodies of the documents a user's client follows. */
async function body(live: Awaited<ReturnType<typeof openClient>>["live"]): Promise<string[]> {
    return (await live.read()).map((row) => TextSpan.plain(TextSpan.array().parse(row["body"])));
}

test("query a body's elements", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // write a body of five characters in one run
    const storage = await TestDatabase.create(documentsDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: document.package },
    });
    const caller = userContext(users.frank, spaceId, { environment: world }).access();
    const [created] = await store.mutate(caller, {
        id: RequestId.create(world),
        calls: [document.call("create", { spaceId })],
    });
    await store.mutate(caller, {
        id: RequestId.create(world),
        calls: [
            document.call("edit", {
                spaceId,
                id: created.id,
                field: "body",
                edits: new TextSequence().change(
                    { from: 0, to: 0, insert: "hello" },
                    { run: "user", offset: 0 },
                ),
            }),
        ],
    });
    const contains = async (run: string, offset: number) =>
        (
            await store.query(
                caller,
                document.call("contains", {
                    spaceId,
                    id: created.id,
                    field: "body",
                    elements: [{ run, offset }],
                }),
            )
        ).isContained;

    // find the run's first and last elements, and neither one past its end nor another run's
    expect({
        first: await contains("user", 0),
        last: await contains("user", 4),
        past: await contains("user", 5),
        other: await contains("other", 0),
    }).toEqual({ first: true, last: true, past: false, other: false });
});

test("create text with marks", async () => {
    // create a body that starts bold and mentions bob
    const world = testSimulation().environment("test");
    const { connect, database } = await serveDocuments(world);
    const alice = connect(users.alice);
    const mention = { type: "mention", value: principal.user.reference("universe", users.bob) };
    const spans = [
        { text: "hello", marks: { bold: true } },
        { text: " world " },
        { node: mention },
    ];
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
        body: spans,
    });

    // read the body back, and the mention's node row
    const nodes = (await database.select().from(textNodeTable)).map((row) => [
        row.type,
        row.value,
        row.count,
    ]);
    expect([
        created.body,
        (await alice.document.get({ scope: spaceId, id: created.id })).body,
        nodes,
    ]).toEqual([spans, spans, [["mention", mention.value, 1]]]);
});

test("edit one chunk of a multi-chunk text via the run index", async () => {
    // create a document spanning several chunks
    const world = testSimulation().environment("test");
    const { connect, database } = await serveDocuments(world);
    const alice = connect(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Long",
        body: Array.from({ length: 12 }, (_, index) => ({
            text: `paragraph ${index}: ${digits(500)}\n`,
        })),
    });
    const before = await database.select().from(textChunkTable);
    const indexed = await database.select().from(textChunkRuns);
    expect(before.length).toBeGreaterThan(2);
    expect(indexed.length).toBeGreaterThanOrEqual(before.length);

    // edit inside the first chunk
    const firstChunk = before.toSorted((left, right) =>
        left.position < right.position ? -1 : 1,
    )[0];
    const firstRun = present(firstChunk?.runs[0], "the first chunk's run");
    await alice.document.edit({
        spaceId,
        id: created.id,
        field: "body",
        edits: [
            {
                insert: "!",
                run: "alice.single",
                start: 0,
                after: { run: firstRun.run, offset: firstRun.start },
            },
        ],
    });
    const after = await database.select().from(textChunkTable);
    const read = (await alice.document.get({ scope: spaceId, id: created.id })).body;
    expect({
        sameChunkCount: after.length === before.length,
        startsWithEdited:
            read[0] !== undefined && "text" in read[0] && read[0].text.startsWith("p!aragraph 0:"),
    }).toEqual({ sameChunkCount: true, startsWithEdited: true });
});

test("replace a body by its whole text and undo it", async () => {
    // create a body, then replace one word by a bold one and add a line
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveDocuments(world);
    const alice = await openClient(world, users.alice, connection(users.alice));
    const created = alice.client.document.create({
        title: "Plan",
        body: [{ text: "plan the trip" }],
    });
    const { id } = await created.predicted;
    await created;
    const text = alice.client.$text(document, id, "body");
    onTestFinished(() => text.close());
    await text.ready;
    const allowed = TextSchema.of(...RICH_TEXT);
    const spans = () => text.read().read().spans(allowed);
    const before = spans();

    // replace, keeping the untouched elements of the first run
    const replaced = [
        { text: "plan the " },
        { text: "long", marks: { bold: true } },
        { text: " walk" },
    ];
    const replacing = alice.client.document.replace({
        id,
        field: "body",
        text: replaced,
        run: "r",
    });
    await replacing.predicted;
    await replacing;
    const after = spans();
    const kept = text.read().read().element(0);

    // undo the replacement back to the first text
    await alice.client.$undoStack.undo();
    const undone = spans();

    expect([before, after, kept, undone]).toEqual([
        [{ text: "plan the trip" }],
        replaced,
        { run: `${id}.body`, offset: 0 },
        [{ text: "plan the trip" }],
    ]);
    expect(alice.errors).toEqual([]);
});

test("replace an emoji whole, refusing a run the text has", async () => {
    // create a body with an emoji, then swap it for one sharing its high surrogate
    const world = testSimulation().environment("test");
    const { connect } = await serveDocuments(world);
    const alice = connect(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
        body: [{ text: "go 😀!" }],
    });
    await alice.document.replace({
        spaceId,
        id: created.id,
        field: "body",
        text: [{ text: "go 😃!" }],
        run: "r",
    });
    const replaced = (await alice.document.get({ scope: spaceId, id: created.id })).body;

    // write again into the run the creation started
    const reused = await refusal(
        alice.document.replace({
            spaceId,
            id: created.id,
            field: "body",
            text: [{ text: "stop" }],
            run: `${created.id}.body`,
        }),
    );

    expect([replaced, reused]).toEqual([
        [{ text: "go 😃!" }],
        [
            "BAD_REQUEST",
            "RUN_INVALID",
            `run '${created.id}.body' is invalid: 'body' already has its elements from 0`,
        ],
    ]);
});

test("splice passages of a body", async () => {
    // splice a bold word, then append a line
    const world = testSimulation().environment("test");
    const { connect } = await serveDocuments(world);
    const alice = connect(users.alice);
    const created = await alice.document.create({
        spaceId,
        title: "Plan",
        body: [{ text: "plan the trip, then the trip back" }],
    });
    await alice.document.splice({
        spaceId,
        id: created.id,
        field: "body",
        replacements: [
            {
                find: [{ text: "trip back" }],
                text: [{ text: "long", marks: { bold: true } }, { text: " walk back" }],
            },
        ],
        run: "s",
    });
    await alice.document.splice({
        spaceId,
        id: created.id,
        field: "body",
        replacements: [{ text: [{ text: "!" }] }],
        run: "t",
    });
    const spliced = (await alice.document.get({ scope: spaceId, id: created.id })).body;

    // splice a passage the body reads twice
    const twice = await refusal(
        alice.document.splice({
            spaceId,
            id: created.id,
            field: "body",
            replacements: [{ find: [{ text: "the" }], text: [{ text: "a" }] }],
            run: "u",
        }),
    );

    expect([spliced, twice]).toEqual([
        [
            { text: "plan the trip, then the " },
            { text: "long", marks: { bold: true } },
            { text: " walk back!" },
        ],
        ["BAD_REQUEST", "TEXT_EDIT_INVALID", "passage is invalid: found more than once"],
    ]);
});

test("stamp the revision of a changed text alone", async () => {
    // create a body, replace it, then replace it with the same text
    const world = testSimulation().environment("test");
    const { connect } = await serveDocuments(world);
    const alice = connect(users.alice);
    const created = await alice.document.create({ spaceId, title: "Plan", body: [{ text: "go" }] });
    const replace = async (text: string) => {
        await alice.document.replace({
            spaceId,
            id: created.id,
            field: "body",
            text: [{ text }],
            run: text,
        });

        return (await alice.document.get({ scope: spaceId, id: created.id })).revision;
    };
    const changed = await replace("stay");
    const unchanged = await replace("stay");

    expect([created.revision, changed, unchanged]).toEqual([1, 2, 2]);
});

test("stamp concurrent text writes in turn, refusing neither", async () => {
    // replace one body twice at once, each in a run of its own
    const world = testSimulation().environment("test");
    const { connect } = await serveDocuments(world);
    const alice = connect(users.alice);
    const created = await alice.document.create({ spaceId, title: "Plan", body: [{ text: "go" }] });
    const replace = async (text: string) =>
        await alice.document.replace({
            spaceId,
            id: created.id,
            field: "body",
            text: [{ text }],
            run: text,
        });
    await Promise.all([replace("go north"), replace("go now")]);
    const read = await alice.document.get({ scope: spaceId, id: created.id });

    expect(read.revision).toBe(3);
});
