import { principal, through } from "@destack/access";
import { eq, type OpenCondition, sql } from "@destack/db";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { type Environment, TaskGroup, waitAborted } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { Identifier, type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { mutation, ObjectTypeReference, Scope } from "@destack/sync";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { draft } from "../../tests/fixture/local.ts";
import { ObjectDescription } from "../object/description.ts";
import { ObjectRemote } from "../replica/remote.ts";
import { defineObject, definePackage, field, type ObjectType } from "../index.ts";
import { Layout } from "../presentation/layout.ts";
import { nested, presentable, shareable } from "../trait/index.ts";
import { LANES } from "../test/lane.ts";
import { edit, note, notebook } from "../test/note.ts";
import { space } from "../test/space.ts";
import { testIdentity, TestObjectStore, testSimulation } from "../test/index.ts";
import { typeDeclaration } from "./catalog.ts";
import { DeviceReplica } from "./index.ts";

/** A page with a layout of the pages that someone commented. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [
            shareable({}),
            presentable({
                title: "title",
                layouts: [
                    Layout.of({
                        name: "discussed",
                        title: t`Discussed`,
                        display: { kind: "list" },
                        where: { remarks: { text: { isNull: false } } },
                    }),
                ],
            }),
        ],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
    { package: LANES },
);

/** A remark on a page. */
const remark = defineObject(
    {
        name: "remark",
        plural: "remarks",
        title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
        scope: space,
        fields: { text: field.string().optional() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: page, delete: "cascade", add: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
    { package: LANES },
);

/** Connect to a database with a session log, as a browser's worker does, over an image if given. */
async function connect(environment: Environment, image?: Uint8Array) {
    const client = await WasmClient.memory(environment);
    if (image !== undefined) {
        await client.deserialize(image);
    }
    const database = connectWasmSqlite(client, [], { name: "device", log: "session", environment });
    onTestFinished(() => database.close());

    return database;
}

/** Close a database and connect to it again. */
async function reconnect(database: Awaited<ReturnType<typeof connect>>, environment: Environment) {
    const image = await database.$client.serialize();
    await database.close();

    return await connect(environment, image);
}

/** Serve Alice's notes, and open her device of drafts over one database, as often as asked. */
async function openNotes(objects: Readonly<Record<string, ObjectType>> = { draft }) {
    // serve her space and create the device's tables
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const { connection, database: home, environment } = await serveNotes({ simulation });
    const database = await connect(environment);
    await DeviceReplica.migrate(database, spaceId, objects);

    // open the device without pushing, or run it until its stack closes
    const options = {
        environment,
        database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", alice),
        remote: connection(alice).at(spaceId),
    };
    const open = () => DeviceReplica.open(options);
    const start = async (connected: DatabaseConnection) => {
        const stack = new AsyncDisposableStack();
        onTestFinished(() => stack.disposeAsync());

        return await DeviceReplica.start({ ...options, database: connected }, stack);
    };

    return { simulation, database, home, environment, open, start };
}

/** List the names of a device's types. */
function names({ $objects }: Pick<DeviceReplica, "$objects">): string[] {
    return $objects.value.map((type) => type.name).toSorted();
}

test("store the references of a known type", async () => {
    // open a device that has notes from its code, without the notebook and space they refer to
    const { database, open } = await openNotes({ note });
    const client = await open();
    onTestFinished(() => client.$close());

    // declare the edits, which refer to notes
    await client.$declare([edit.typeReference]);
    const stored = await database.select({ key: typeDeclaration.key }).from(typeDeclaration);
    const references = [edit, note, notebook, space].map((type) =>
        ObjectTypeReference.key(type.typeReference),
    );

    expect(stored.map(({ key }) => key).toSorted()).toEqual(references.toSorted());
});

test("compile the stored types once on opening", async () => {
    // open a device for the first time, then with the notes it declared
    const { simulation, open } = await openNotes();
    const compiles = async (run: () => Promise<string[]>) => {
        const before = await Recording.read(simulation.telemetry);
        const types = await run();
        const { spans } = (await Recording.read(simulation.telemetry)).since(before);

        return {
            types,
            compiles: spans.filter((span) => span.name === "destack.object.catalog.compile").length,
        };
    };
    const first = await compiles(async () => {
        const client = await open();
        const types = names(client);
        await client.$declare([note.typeReference]);
        await client.$call(client.$type(notebook.typeReference), "create", { name: "Travel" })
            .predicted;
        await client.$close();

        return types;
    });
    const second = await compiles(async () => {
        const client = await open();
        onTestFinished(() => client.$close());

        return names(client);
    });

    // compile the first opening and its declaration, then the second opening alone
    expect({ first, second }).toEqual({
        first: { types: ["draft"], compiles: 2 },
        second: { types: ["draft", "note", "notebook", "space"], compiles: 1 },
    });
});

test.for([
    { stored: "of another format" },
    { stored: "with an unknown value" },
    { stored: "without a type it refers to" },
    { stored: "without a type it counts" },
] as const)("open with a stored type $stored and push the queued change", async ({ stored }) => {
    // declare notes and queue a notebook on a device that does not push
    const { database, home, environment, open, start } = await openNotes();
    const first = await open();
    await first.$declare([note.typeReference]);
    await first.$call(first.$type(notebook.typeReference), "create", { name: "Travel" }).predicted;
    await first.$close();

    // break one stored type
    const isNotebook = eq(typeDeclaration.key, ObjectTypeReference.key(notebook.typeReference));
    const isNote = eq(typeDeclaration.key, ObjectTypeReference.key(note.typeReference));
    const isSpace = eq(typeDeclaration.key, ObjectTypeReference.key(space.typeReference));
    const unknown = { ...ObjectDescription.of(notebook), definition: { fields: { $other: 1 } } };
    await database.transaction(async (transaction) => {
        // write another format
        if (stored === "of another format") {
            await transaction
                .update(typeDeclaration)
                .set({ description: { format: "another" } })
                .where(isNotebook);
        }
        // write a value no release knows
        else if (stored === "with an unknown value") {
            await transaction
                .update(typeDeclaration)
                .set({ description: unknown })
                .where(isNotebook);
        }
        // delete the space the notes refer to
        else if (stored === "without a type it refers to") {
            await transaction.delete(typeDeclaration).where(isSpace);
        }
        // delete the notes that the notebook counts
        else {
            await transaction.delete(typeDeclaration).where(isNote);
        }
    });

    // open the database again without the notes, with the change and its row still stored
    const reopened = await reconnect(database, environment);
    const second = await start(reopened);
    const opened = names(second);
    const queued = (await reopened.select().from(mutation)).map((row) => row.state);

    // declare the notes again, which pushes the change
    await second.$declare([note.typeReference]);
    await expect
        .poll(async () => await home.select({ name: notebook.table.name }).from(notebook.table))
        .toEqual([{ name: "Travel" }]);
    expect({ opened, queued, again: names(second) }).toEqual({
        opened: ["draft"],
        queued: ["queued"],
        again: ["draft", "note", "notebook", "space"],
    });
});

test("open offline with stored types from before a layout", async () => {
    // serve a page with a remark, and another page
    const simulation = testSimulation();
    const pages = definePackage({ ...testIdentity, objects: [page, remark] }, { package: LANES });
    const alice = Identifier.create("user", simulation.environment("test"));
    const caller = principal.user.reference(Scope.universe.id, alice);
    await using served = await TestObjectStore.open({
        packages: [pages],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
        simulation,
    });
    const { environment } = served;
    const home = served.as(alice).client(pages);
    const discussed = await home.page.create({ spaceId, title: "Discussed" });
    await home.remark.create({
        spaceId,
        parent: page.reference(spaceId, discussed.id),
        text: "Good",
    });
    await home.page.create({ spaceId, title: "Quiet" });

    // read the pages on a device, and close it with a page that it did not send
    let database = await connect(environment);
    const start = async (remote: ObjectRemote) => {
        database = await reconnect(database, environment);
        const client = await DeviceReplica.open({
            environment,
            database,
            objects: { draft },
            scope: spaceId,
            caller,
            remote,
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$run(signal));
        const close = async () => {
            await simulation.wait(tasks.close());
            await simulation.wait(client.$close());
        };

        return { client, close };
    };
    const list = async (client: DeviceReplica, where: OpenCondition = {}) => {
        // read what the device shows at first, without waiting for its home
        const type = client.$type(page.typeReference);
        const listed = client.$collection(type).findMany({ where }).subscribe();
        onTestFinished(() => listed.close());
        const rows = await simulation.wait(listed.read());

        return rows.map((row) => schema.looseObject({ title: schema.string() }).parse(row).title);
    };
    const off: ObjectRemote = {
        ...ObjectRemote.unanswered(),
        push: async (_home, _batch, signal) => {
            // wait until stopped, as a push without a connection does
            await waitAborted(present(signal, "the push's signal"));
            throw signal?.reason;
        },
    };
    const online = () => served.as(alice).connect(pages, { scope: spaceId });
    const first = await start(online());
    await simulation.wait(first.client.$declare([page.typeReference]));
    await expect.poll(async () => await list(first.client)).toHaveLength(2);
    await first.close();
    const unsent = await start(off);
    await unsent.client.$collection(page).create({ spaceId, title: "Unsent" }).predicted;
    await unsent.close();

    // delete the stored remark, as a device of before the layout lacks it
    await database.transaction(async (transaction) => {
        const key = ObjectTypeReference.key(remark.typeReference);
        await transaction.delete(typeDeclaration).where(eq(typeDeclaration.key, key));
    });

    // open it offline: the pages list, and only the layout refuses
    const offline = await start(off);
    await simulation.wait(offline.client.$declare([page.typeReference]));
    const followed = { remarks: { text: "Good" } };
    const away = {
        types: names(offline.client),
        pages: (await list(offline.client)).toSorted(),
        discussed: await refusal(list(offline.client, followed)),
    };
    await offline.close();

    // open it online: the change is sent, and the layout lists its page
    const again = await start(online());
    await simulation.wait(again.client.$declare([page.typeReference]));
    await expect.poll(() => list(again.client)).toHaveLength(3);
    await expect.poll(() => names(again.client)).toEqual(["draft", "page", "remark", "space"]);
    await expect
        .poll(async () =>
            (await home.page.findMany({ scope: spaceId })).map(({ title }) => title).toSorted(),
        )
        .toEqual(["Discussed", "Quiet", "Unsent"]);
    await expect.poll(() => list(again.client, followed)).toEqual(["Discussed"]);
    await again.close();

    expect(away).toEqual({
        types: ["draft", "page", "space"],
        pages: ["Discussed", "Quiet", "Unsent"],
        discussed: [
            "SERVICE_UNAVAILABLE",
            "TYPE_UNAVAILABLE",
            "type of 'page.remarks' is unavailable: not described yet",
        ],
    });
});

test.for([{ release: "2020.1.0" }, { release: "2099.1.0" }] as const)(
    "take the device's own type over a stored one of release $release",
    async ({ release }) => {
        // store the drafts with a field more at another release
        const { database, open } = await openNotes();
        const description = ObjectDescription.of(draft);
        const fields = JsonValue.object(description.definition["fields"]);
        const [title] = Object.values(fields);
        const changed: JsonObject = {
            ...description,
            package: { ...description.package, version: release },
            definition: { ...description.definition, fields: { ...fields, extra: title ?? null } },
        };
        database.state.declare([typeDeclaration]);
        await database.transaction(async (transaction) => {
            await transaction.insert(typeDeclaration).values({
                scope: spaceId,
                key: ObjectTypeReference.key(draft.typeReference),
                description: changed,
            });
        });

        // read and write the device's own drafts
        const client = await open();
        onTestFinished(() => client.$close());
        const columns = await database.execute(
            sql`SELECT name FROM pragma_table_info(${draft.sqlName}) WHERE name = 'extra'`,
            schema.object({ name: schema.string() }),
        );
        expect({ isOwn: client.$type(draft.typeReference) === draft, columns }).toEqual({
            isOwn: true,
            columns: [],
        });
    },
);

test("delete stored types with a layout of another release", async () => {
    // store pages whose layout has a display that this release does not know
    const { database, open } = await openNotes();
    const first = await open();
    await first.$close();
    const [described, referenced] = [page, space].map((type) => ObjectDescription.of(type));
    const text = JSON.stringify(described);
    const changed = text.replace('"display":{"kind":"list"}', '"display":{"kind":"other"}');
    expect(changed).not.toBe(text);
    await database.transaction(async (transaction) => {
        await transaction.insert(typeDeclaration).values([
            {
                scope: spaceId,
                key: ObjectTypeReference.key(page.typeReference),
                description: schema.jsonObject().parse(JSON.parse(changed)),
            },
            {
                scope: spaceId,
                key: ObjectTypeReference.key(space.typeReference),
                description: schema.jsonObject().parse(referenced),
            },
        ]);
    });

    // open with the device's own types alone, and the stored ones gone
    const client = await open();
    onTestFinished(() => client.$close());
    const stored = await database.select({ key: typeDeclaration.key }).from(typeDeclaration);
    expect({ types: names(client), stored }).toEqual({ types: ["draft"], stored: [] });
});

test("skip idle stored types when opening a scope", async () => {
    // declare notes without creating any rows or keeping any queries, so notes are idle on reopen
    const { simulation, open } = await openNotes();
    const first = await open();
    await first.$declare([note.typeReference]);
    await first.$close();

    // reopen and verify only the device's own types are compiled on open
    const before = await Recording.read(simulation.telemetry);
    const second = await open();
    onTestFinished(() => second.$close());
    const { spans } = (await Recording.read(simulation.telemetry)).since(before);
    const compiles = spans.filter((span) => span.name === "destack.object.catalog.compile").length;

    expect({ types: names(second), compiles }).toEqual({
        types: ["draft"],
        compiles: 1,
    });
});

test("reopen a scope opened with $at after declaring a type offline", async () => {
    // open the device, open the scope with $at, declare notes, and close that scoped client
    const { open } = await openNotes();
    const base = await open();
    onTestFinished(() => base.$close());
    const first = await base.$at(spaceId);
    await first.$declare([note.typeReference]);
    await first.$close();

    // reopen the same scope with $at without touching the network
    const second = await base.$at(spaceId);
    onTestFinished(() => second.$close());

    expect(names(second)).toEqual(["draft", "note", "notebook", "space"]);
});

test("read an empty list of an idle stored type offline", async () => {
    // declare notes without creating any rows, then close
    const { simulation, database, open } = await openNotes();
    const first = await open();
    await first.$declare([note.typeReference]);
    await first.$close();

    // reopen without a connection, declare notes from the stored catalog, and read an empty list
    const environment = simulation.environment("test");
    const offline = await DeviceReplica.open({
        environment,
        database,
        objects: { draft },
        scope: spaceId,
        caller: principal.user.reference("universe", Identifier.create("user", environment)),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => offline.$close());
    await offline.$declare([note.typeReference]);
    const listed = offline.$collection(offline.$type(note.typeReference)).findMany().subscribe();
    onTestFinished(() => listed.close());
    const rows = await listed.read();

    expect(rows).toEqual([]);
});

test("migrate an empty database once", async () => {
    // open a device on a brand-new database without a prior DeviceReplica.migrate call
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    const before = await Recording.read(simulation.telemetry);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { draft },
        scope: spaceId,
        caller: principal.user.reference("universe", Identifier.create("user", environment)),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => client.$close());
    const { spans } = (await Recording.read(simulation.telemetry)).since(before);
    const migrates = spans.filter((span) => span.name === "destack.database.migrate").length;

    expect({ types: names(client), migrates }).toEqual({ types: ["draft"], migrates: 1 });
});

test("finish a broken migration", async () => {
    // simulate a tab closing mid-start after migrating only type_declaration
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await storage.database.migrate([], { scope: spaceId, local: [typeDeclaration] });

    // open recovers by completing the full migration cleanly
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { draft },
        scope: spaceId,
        caller: principal.user.reference("universe", Identifier.create("user", environment)),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => client.$close());

    expect(names(client)).toEqual(["draft"]);
});

test("refuse an older format", async () => {
    // open once, downgrade the format stamp in __destack_log_epoch, then reopen on a fresh connection
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const memory = await WasmClient.memory(environment);
    const caller = principal.user.reference("universe", Identifier.create("user", environment));
    const firstDatabase = connectWasmSqlite(memory, [], { name: "notes", environment });
    const first = await DeviceReplica.open({
        environment,
        database: firstDatabase,
        objects: { draft },
        scope: spaceId,
        caller,
        remote: ObjectRemote.unanswered(),
    });
    await first.$close();
    await firstDatabase.run(
        sql`UPDATE __destack_log_epoch SET format = 'destack.db.database/1' WHERE slot = 1`,
    );

    // reopen on a fresh connection so declareApplied checks the stored format
    const secondDatabase = connectWasmSqlite(memory, [], { name: "notes", environment });
    const refused = await refusal(
        DeviceReplica.open({
            environment,
            database: secondDatabase,
            objects: { draft },
            scope: spaceId,
            caller,
            remote: ObjectRemote.unanswered(),
        }),
    );

    expect(refused).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        "database is not supported: format 'destack.db.database/1' is not supported: this reads 'destack.db.database/3' to 'destack.db.database/4': create the database again",
    ]);
});

test("send unsent change without its type", async () => {
    // serve Alice's space and open her device offline with notebooks and notes
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const { connection, database: home, environment } = await serveNotes({ simulation });
    const caller = principal.user.reference("universe", alice);
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    const writer = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller,
        remote: ObjectRemote.unanswered(),
    });
    const created = await writer.notebook.create({ name: "Travel" }).predicted;
    await writer.$close();

    // reopen online with notes alone, as after an update whose own types became fewer
    const stack = new AsyncDisposableStack();
    onTestFinished(() => stack.disposeAsync());
    const updated = await DeviceReplica.start(
        {
            environment,
            database: storage.database,
            objects: { note },
            scope: spaceId,
            caller,
            remote: connection(alice).at(spaceId),
        },
        stack,
    );

    // declare notebook so its table and unsent change reach the home server
    await updated.$declare([notebook.typeReference]);
    await expect
        .poll(
            async () =>
                await home
                    .select({ id: notebook.table.id, name: notebook.table.name })
                    .from(notebook.table),
        )
        .toEqual([{ id: created.id, name: "Travel" }]);
});
