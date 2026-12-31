import { testSimulation, testIdentity, testEvents, TestObjectStore } from "../test/index.ts";
import {
    defineObject,
    field,
    ObjectDescription,
    ObjectTypePool,
    type ObjectType,
    tablesOf,
} from "../index.ts";
import { users } from "../../tests/fixture/user.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { TABLE, defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { present, schema, Uuid } from "@destack/schema";
import { ObjectConnection } from "../client/index.ts";
import { ObjectConnectionState } from "./remote.ts";
import { CallError } from "../error/call.ts";
import { tapSocket } from "../../tests/fixture/socket.ts";
import { TEST_CONNECTION_URL } from "../test/caller.ts";
import { defineServer } from "../server/index.ts";
import { through } from "@destack/access";
import { PackageVersion } from "@destack/package";
import { definePackage } from "@destack/object";
import { testCallKey } from "@destack/object/test";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { edit, note, notebook, reader, notesPackage } from "../test/note.ts";
import objectPackage from "../package.ts";
import { ObjectTypeReference, RequestId, Scope } from "@destack/sync";
import { ObjectRemote } from "./remote.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { testLocal } from "../test/server.ts";

/** A row's identifier. */
const Identified = schema.looseObject({ id: schema.string() });

/** Find a declared type by name. */
function typeOf(objects: readonly ObjectType[]): (name: string) => ObjectType {
    return (name) =>
        present(
            objects.find((each) => each.name === name),
            `type ${name}`,
        );
}

/** Reach the served notes as a user, with the types their descriptions declare. */
async function connectNotes(served: Awaited<ReturnType<typeof serveNotes>>) {
    // declare the types from their descriptions, as a manifest lists them
    const objects = ObjectTypePool.of([space]).declare([
        ObjectDescription.of(notebook),
        ObjectDescription.of(note),
    ]);
    const client = served.connection(users.alice);

    return { client, type: typeOf(objects) };
}

test("stop a mutation's push once its signal aborts", async () => {
    // push to a home that never answers, then stop the push
    const world = testSimulation().environment("client");
    const pending = Promise.withResolvers<never>();
    const remote = {
        push: (_home: string, _push: unknown, signal?: AbortSignal) => {
            signal?.addEventListener("abort", () => pending.reject(signal.reason));

            return pending.promise;
        },
    };
    const stopping = new AbortController();
    const mutation = {
        id: RequestId.create(world),
        calls: [
            note.call("update", {
                ...note.target({ scope: spaceId, id: `note-${Uuid.v7(world)}` }),
                title: "Final",
            }),
        ],
    };
    const pushed = ObjectRemote.mutate(remote, spaceId, mutation, undefined, stopping.signal);
    stopping.abort(new Error("stopped"));

    // the push fails with the signal's reason
    await expect(pushed).rejects.toThrow("stopped");
});

test("list missing referenced types", () => {
    // index the platform's space, then describe the note alone and beside its notebook
    const pool = ObjectTypePool.of([space]);

    // miss the notebook a note nests in, and nothing once the notebook is described too
    expect([
        pool.missing([ObjectDescription.of(note)]),
        pool.missing([ObjectDescription.of(notebook), ObjectDescription.of(note)]),
    ]).toEqual([[notebook.typeReference], []]);
});

test("call by descriptions", async () => {
    const { client, type } = await connectNotes(await serveNotes());

    // create a notebook and a note by name, the note pushed as a mutation of one call
    const book = Identified.parse(await client.run(type("notebook"), "create", { name: "Travel" }));
    const tickets = Identified.parse(
        await client.run(type("note"), "create", { parent: { id: book.id }, title: "Tickets" }),
    );
    await client.run(type("note"), "create", { parent: { id: book.id }, title: "Maps" });

    // list the notes a condition selects, in order, and read one by its get method
    const listed = await client.list(type("note"), {
        where: { parent: { id: book.id } },
        orderBy: { title: "asc" },
    });
    const read = await client.run(type("note"), "get", { id: tickets.id });
    expect([
        listed.map((row) => row["title"]),
        schema.looseObject({ title: schema.string() }).parse(read).title,
    ]).toEqual([["Maps", "Tickets"], "Tickets"]);

    // refuse input the method's schema rejects, and an unknown method
    expect(await refusal(client.run(type("note"), "create", { title: 5 }))).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: title: invalid input: expected string, received number",
    ]);
    expect(await refusal(client.run(type("note"), "archive", {}))).toEqual([
        "BAD_REQUEST",
        "METHOD_INVALID",
        "method 'archive' is invalid: unknown to 'note'",
    ]);
});

test("list across pages", async () => {
    // serve notes from a server cutting each page to one row, reading each call's page request
    const served = await serveNotes();
    const objects = ObjectTypePool.of([space]).declare([
        ObjectDescription.of(notebook),
        ObjectDescription.of(note),
    ]);
    const network = served.network(users.alice);
    const pages: unknown[] = [];
    const type = typeOf(objects);
    const client = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: served.authorize(users.alice),
        network: {
            ...network,
            websocket: (url, protocols) =>
                tapSocket(network.websocket(url, protocols), (frame) => {
                    // record each page a call asks for, and cut it to one row
                    const page = /"limit":(\d+)/u.exec(frame);
                    if (page !== null) {
                        pages.push([page[1], frame.includes('"cursor"')]);
                    }

                    return frame.replace(/"limit":\d+/u, '"limit":1');
                }),
        },
        environment: served.environment,
    });
    const book = Identified.parse(await client.run(type("notebook"), "create", { name: "Travel" }));
    for (const title of ["Maps", "Tickets", "Visas"]) {
        await client.run(type("note"), "create", { parent: { id: book.id }, title });
    }
    pages.splice(0);

    // list them all page by page, then two of them
    const query = { where: { parent: { id: book.id } }, orderBy: { title: "asc" } } as const;
    const all = await client.list(type("note"), query);
    const every = pages.splice(0);
    const two = await client.list(type("note"), { ...query, limit: 2 });
    expect({
        all: all.map((row) => row["title"]),
        every,
        two: two.map((row) => row["title"]),
        limited: pages,
    }).toEqual({
        all: ["Maps", "Tickets", "Visas"],
        every: [
            ["1000", false],
            ["1000", true],
            ["1000", true],
        ],
        two: ["Maps", "Tickets"],
        limited: [
            ["2", false],
            ["1", true],
        ],
    });
});

test("describe and declare remotely", async () => {
    const { client } = await connectNotes(await serveNotes());

    // describe every served type through the store, then declare each from the descriptions
    const declared = ObjectTypePool.of([]).declare(await client.types(spaceId));
    const unknown = { packageId: note.package.id, type: "page" };

    expect(declared.map((each) => [each.name, each.table[TABLE].sqlName])).toEqual([
        ["reader", reader.table[TABLE].sqlName],
        ["space", space.table[TABLE].sqlName],
        ["edit", edit.table[TABLE].sqlName],
        ["note", note.table[TABLE].sqlName],
        ["notebook", notebook.table[TABLE].sqlName],
    ]);
    const known = [edit, note, space].map((type) => ObjectTypeReference.key(type.typeReference));
    const types = [unknown, notebook.typeReference];
    const described = await client.types(spaceId, { types, known });
    expect(described.map(({ name }) => name)).toEqual(["notebook"]);
});

/** A shelf of a space: a separate scope, which bookmarks live in. */
const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: {
            /** The shelf's name. */
            name: field.string().labeled(t.context("label")`name`),
        },
        container: "scope",
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create() }),
);

/** A label another package stores, which bookmarks refer to though the store serves no labels. */
const label = defineObject({
    name: "label",
    plural: "labels",
    title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
    scope: space,
    fields: {
        /** The label's text. */
        text: field.string(),
    },
    access: {
        permissions: { read: through("scope", "read") },
    },
});

/** A bookmark stored on a shelf. */
const bookmark = defineObject(
    {
        name: "bookmark",
        plural: "bookmarks",
        title: t`${plural(argument("count"), { one: "bookmark", other: "bookmarks" })}`,
        scope: shelf,
        fields: {
            /** The bookmarked address. */
            url: field.string(),
            /** The label of the bookmark, absent for none. */
            label: field.reference(() => label).optional(),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create() }),
);

test("read within the bound space", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve shelves and their bookmarks over HTTP, bound to the space
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [
                    objectPackage,
                    notesPackage,
                    { objects: { shelf, bookmark }, tables: [] },
                ],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const shelves = definePackage({
        ...testIdentity,
        objects: [shelf, bookmark],
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(shelves, {}))],
            chain: async () => undefined,
            origin: { package: PackageVersion.of(shelves) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
            environment: world,
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // create a shelf, store a bookmark on it, and read the bookmark through a client of the space
    const type = typeOf([shelf, bookmark]);
    const client = served.as(users.alice).connect(shelves, {
        scope: spaceId,
        homes: (home) => served.as(users.alice).connect(shelves, { scope: home }),
    });
    const created = Identified.parse(
        await client.run(type("shelf"), "create", { name: "Reading" }),
    );
    const marked = Identified.parse(
        await client.run(type("bookmark"), "create", {
            shelfId: created.id,
            url: "https://destack.com",
        }),
    );
    const read = await client.run(type("bookmark"), "get", { shelfId: created.id, id: marked.id });

    // refuse a shelf of another space
    const elsewhere = `shelf-${Uuid.v7(world)}`;
    const refused = await client.run(type("bookmark"), "list", { shelfId: elsewhere }).then(
        () => "read",
        (error: { code?: string }) => error.code,
    );

    // describe the bookmark with every type it refers to, the label the store serves none of among them
    const described = await client.types(spaceId, { types: [bookmark.typeReference] });

    // leave out those the asker knows, though the bookmark refers to them
    const lacking = await client.types(spaceId, {
        types: [bookmark.typeReference],
        known: described
            .filter((each) => each.name === "label" || each.name === "space")
            .map((each) => ObjectDescription.key(each)),
    });

    expect([
        schema.looseObject({ url: schema.string() }).parse(read).url,
        refused,
        described.map((each) => each.name).toSorted(),
        lacking.map((each) => each.name).toSorted(),
    ]).toEqual([
        "https://destack.com",
        "NOT_FOUND",
        ["bookmark", "label", "shelf", "space"],
        ["bookmark", "shelf"],
    ]);
});

/** Read a revoked session's refusal. */
function revoked(message: string): Error {
    return new CallError("UNAUTHORIZED", {
        reason: "SESSION_UNAUTHENTICATED",
        domain: "@destack/account",
        message,
    });
}

test("match a connection's refusal by domain and reason", () => {
    const refused = ObjectConnectionState.offline(revoked("the session revoked"));
    const lost = ObjectConnectionState.offline(new Error("connection is unavailable: lost"));

    // match by domain and reason
    expect([
        ObjectConnectionState.isRefusal(refused, revoked("the grant revoked")),
        ObjectConnectionState.isRefusal(refused, new Error("the session revoked")),
        ObjectConnectionState.isRefusal(lost, revoked("the session revoked")),
        ObjectConnectionState.isRefusal(
            ObjectConnectionState.online,
            revoked("the session revoked"),
        ),
    ]).toEqual([true, false, false, false]);
});

test("combine connections to the first offline one with its failure", () => {
    const lost = ObjectConnectionState.offline(new Error("connection is unavailable: lost"));
    const lostAgain = ObjectConnectionState.offline(new Error("connection is unavailable: lost"));
    const refused = ObjectConnectionState.offline(new Error("connection is unavailable: refused"));
    const { connecting, online } = ObjectConnectionState;

    // take the first offline state, else online once any answered, else connecting
    expect([
        ObjectConnectionState.combine([online, lost, refused]),
        ObjectConnectionState.combine([connecting, online]),
        ObjectConnectionState.combine([connecting]),
        ObjectConnectionState.combine([]),
    ]).toEqual([lost, online, connecting, connecting]);

    // match offline states by their failure, others by their status
    expect([
        ObjectConnectionState.equals(lost, lostAgain),
        ObjectConnectionState.equals(lost, refused),
        ObjectConnectionState.equals(online, { status: "online" }),
        ObjectConnectionState.equals(online, connecting),
    ]).toEqual([true, false, true, false]);
});
