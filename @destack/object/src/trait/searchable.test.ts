import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { principal, relation } from "@destack/access";
import { defineDatabase, type JsonCondition } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { expect, onTestFinished, test } from "@destack/test";
import {
    defineObject,
    field,
    tablesOf,
    searchable,
    textChunkTable,
    CHUNK_CHARACTERS,
    TextSequence,
    Searchable,
} from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import type { Environment } from "@destack/environment";
import { ObjectStore } from "../server/store.ts";

/** The space with the notes. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d2");

/** Notes searched by their title, their status and the name of their source. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            status: field.enum(["draft", "published"]),
            source: field.struct({ name: field.string().default("") }).default({ name: "" }),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [searchable({ text: ["title", "status", "sourceName"], sort: ["title"] })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        list: method.list(),
    }),
);

test("search searchable fields", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        defineDatabase({
            name: "notes",
            ...tablesOf({
                packages: [objectPackage, { objects: { note }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([note]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: note.package },
    });
    const context = userContext(users.frank, spaceId, { environment: world });

    // write three notes, then rename one
    const written = await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            note.call("create", { spaceId, title: "Ada Lovelace", status: "draft" }),
            note.call("create", { spaceId, title: "Analytical Engine", status: "published" }),
            note.call("create", {
                spaceId,
                title: "Café notes",
                status: "published",
                source: { name: "Mara Lind" },
            }),
        ],
    });
    await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [note.call("update", { spaceId, id: written[1].id, title: "Engine of Ada" })],
    });

    // list only by a search, beside a condition, and by a search matching nothing
    const titles = async (where: JsonCondition) =>
        (
            await store.query(
                context.access(),
                note.call("list", { spaceId, where, orderBy: { title: "asc" } }),
            )
        ).items.map((item: { readonly title: string }) => item.title);
    expect({
        ada: await titles({ SEARCH: "ada" }),
        publishedAda: await titles({ SEARCH: "ada pub" }),
        draftAda: await titles({ AND: [{ SEARCH: "ada" }, { status: "draft" }] }),
        cafe: await titles({ SEARCH: "CAFÉ" }),
        source: await titles({ SEARCH: "lind" }),
        none: await titles({ SEARCH: "zzz" }),
    }).toEqual({
        ada: ["Ada Lovelace", "Engine of Ada"],
        publishedAda: ["Engine of Ada"],
        draftAda: ["Ada Lovelace"],
        cafe: ["Café notes"],
        source: ["Café notes"],
        none: [],
    });
});

/** Documents searched by their title and their text body. */
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            body: field.text(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [searchable({ text: ["title", "body"] })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        list: method.list(),
    }),
);

/** Build a new request identifier. */
function request(world: Environment): string {
    return RequestId.create(world);
}

test("search text across chunks", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        defineDatabase({
            name: "documents",
            ...tablesOf({
                packages: [objectPackage, { objects: { document }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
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
    const context = userContext(users.frank, spaceId, { environment: world });

    // write a long body whose first and last words land in different chunks, and a short one
    const [physics, notes] = await store.mutate(context.access(), {
        id: request(world),
        calls: [
            document.call("create", { spaceId: spaceId, title: "Physics" }),
            document.call("create", { spaceId: spaceId, title: "Quantum notes" }),
        ],
    });
    const filler = "wave ".repeat(CHUNK_CHARACTERS / 5);
    const long = `quantum ${filler}entanglement`;
    await store.mutate(context.access(), {
        id: request(world),
        calls: [
            document.call("edit", {
                spaceId: spaceId,
                id: physics.id,
                field: "body",
                edits: new TextSequence().change(
                    { from: 0, to: 0, insert: long },
                    { run: "user.1", offset: 0 },
                ),
            }),
            document.call("edit", {
                spaceId: spaceId,
                id: notes.id,
                field: "body",
                edits: new TextSequence().change(
                    { from: 0, to: 0, insert: "nothing new" },
                    { run: "user.2", offset: 0 },
                ),
            }),
        ],
    });

    // search titles, bodies across chunks, both together, and words no document has
    const chunks = await storage.database.select().from(textChunkTable);
    const titles = async (search: string) =>
        (
            await store.query(
                context.access(),
                document.call("list", {
                    spaceId: spaceId,
                    where: { SEARCH: search },
                    orderBy: { title: "asc" },
                }),
            )
        ).items.map((item: { readonly title: string }) => item.title);
    expect({
        chunked: chunks.filter((row) => row.parentId === physics.id).length > 1,
        endsAtWords: chunks
            .filter((row) => row.parentId === physics.id)
            .toSorted((left, right) => (left.position < right.position ? -1 : 1))
            .slice(0, -1)
            .every((row) => row.text.endsWith(" ")),
        quantum: await titles("quantum"),
        acrossChunks: await titles("quantum entang"),
        titleAndBody: await titles("notes nothing"),
        none: await titles("quantum zebra"),
    }).toEqual({
        chunked: true,
        endsAtWords: true,
        quantum: ["Physics", "Quantum notes"],
        acrossChunks: ["Physics"],
        titleAndBody: ["Quantum notes"],
        none: [],
    });
});

test("index a relation filter by its stored column", () => {
    // filter notes by their owner and sort them by title
    const roles = Searchable.of({
        searchable: { filter: ["owner"], sort: ["title"] },
        fields: note.declared.fields,
    });

    // expect the owner's identifier column beside the title's own
    expect(roles?.columns).toEqual(["ownerId", "title"]);
});
