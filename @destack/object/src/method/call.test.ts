import { testSimulation, auditedActions, testEvents, serversOf } from "../test/index.ts";
import { Environment } from "@destack/environment";
import { type CallableName, defineObject, field, tablesOf } from "../index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { none, principal, relation } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users, userName } from "../../tests/fixture/user.ts";
import { CallError } from "@destack/object";
import { testCallKey } from "@destack/object/test";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { createRouterClient } from "@destack/object/server";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space containing the shelves. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000011");

/** Books their owners shelve. */
const book = defineObject(
    {
        name: "book",
        plural: "books",
        title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            shelf: field.string(schema.string().min(1)),
            isTidy: field.boolean().default(false),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["shelf"] }),
        update: method.update({ fields: ["isTidy"] }),
        tidy: method.updateMany({ fields: ["isTidy"], match: ["shelf"] }),
        tidyAll: method.updateMany({ fields: ["isTidy"], match: ["owner"] }),
    }),
);

/** Loan slips the space writes for a borrower, whom only the space sets. */
const slip = defineObject(
    {
        name: "slip",
        plural: "slips",
        title: t`${plural(argument("count"), { one: "slip", other: "slips" })}`,
        scope: space,
        fields: {
            borrower: field.reference(principal.user).caller(),
            shelf: field.string(),
            isReturned: field.boolean().default(false),
        },
        access: {
            permissions: { read: relation("borrower"), issue: none() },
            reserved: ["read"],
        },
    },
    (method) => ({
        issue: method.create({ permission: "issue", visibility: "package" }),
        close: method.update({ permission: "issue", visibility: "package" }),
    }),
);

/** Shelves their owners tidy, tidying their books with them. */
const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), name: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["name"] }),
        tidy: method.mutation({
            title: t`Tidy`,
            permission: "write",
            output: schema.object({ count: schema.number() }),
        }),
        straighten: method.mutation({
            title: t`Straighten`,
            permission: "write",
            input: schema.object({ book: schema.string() }),
        }),
        lend: method.mutation({
            title: t`Lend`,
            permission: "write",
            input: schema.object({ borrower: schema.identifier("user") }),
            output: schema.object({ slip: schema.string() }),
        }),
        misfile: method.mutation({ title: t`Misfile`, permission: "write" }),
        forge: method.mutation({
            title: t`Forge`,
            permission: "write",
            input: schema.object({ borrower: schema.identifier("user") }),
        }),
    }),
).implement({
    methods: {
        // tidy the shelf's books as the caller
        tidy: async (call) =>
            call
                .mutate(call.caller, [
                    book.call("tidy", { where: { shelf: call.target.name }, isTidy: true }),
                ])
                .then(([tidied]) => tidied),
        // tidy one book of the caller as the caller
        straighten: async (call) => {
            await call.mutate(call.caller, [
                book.call("update", { id: call.input.book, isTidy: true }),
            ]);

            return call.target;
        },
        // issue a slip to the borrower as the space and close it
        lend: async (call) => {
            const [slipped] = await call.mutate(call.self, [
                slip.call("issue", {
                    borrower: principal.user.reference(Scope.universe.id, call.input.borrower),
                    shelf: call.target.name,
                }),
            ]);
            const issued = schema.looseObject({ id: schema.string() }).parse(slipped);
            await call.mutate(call.self, [slip.call("close", { id: issued.id, isReturned: true })]);

            return { slip: issued.id };
        },
        // issue a slip as the caller, who has no permission to
        forge: async (call) => {
            await call.mutate(call.caller, [
                slip.call("issue", {
                    borrower: principal.user.reference(Scope.universe.id, call.input.borrower),
                    shelf: call.target.name,
                }),
            ]);

            return call.target;
        },
        // shelve a book on an unnamed shelf, which the book's schema refuses
        misfile: async (call) => {
            await call.mutate(call.caller, [book.call("create", { shelf: "" })]);

            return call.target;
        },
    },
});

/** The database with the shelves, the books, their access and the journal. */
const shelfDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { book, shelf, slip }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

/** Read a call's refusal as the server reports it to its caller. */
function reported(
    pending: Promise<unknown>,
    world: Pick<Environment, "telemetry">,
): Promise<"done" | readonly [string, string, string]> {
    return refusal(
        pending.catch((error: unknown) => {
            throw CallError.report(error, world.telemetry);
        }),
    );
}

test("invoke as the caller", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(shelfDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([book, shelf, slip]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: book.package,
        },
    });
    let context = userContext(users.frank, spaceId, { environment: world });
    const call = <Object extends typeof book | typeof shelf, Name extends CallableName<Object>>(
        object: Object,
        name: Name,
        input: NoInfer<RequestInput<Object, Name>>,
    ) =>
        request(
            store,
            object,
            name,
            spaceId,
            { requestId: RequestId.create(world), ...input },
            context,
        );

    // shelve two books of user-1 and one of user-2 on the same shelf name
    const home = await call(shelf, "create", { name: "home" });
    await call(book, "create", { shelf: "home" });
    await call(book, "create", { shelf: "home" });
    context = userContext(users.grace, spaceId, { environment: world });
    const foreign = await call(book, "create", { shelf: "home" });

    // tidy user-1's writable books on the shelf, auditing the shelf's call alone
    context = userContext(users.frank, spaceId, { environment: world });
    const before = (await auditedActions(storage.database, "caller")).length;
    const tidied = await call(shelf, "tidy", { id: home.id });
    const auditedTidy = (await auditedActions(storage.database, "caller")).slice(before);

    // refuse straightening user-2's book through user-1's shelf, rolling back the whole call
    expect(await refusal(call(shelf, "straighten", { id: home.id, book: foreign.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `book '${foreign.id}' not found`,
    ]);
    const rows = await storage.database
        .select({ owner: book.table.ownerId, isTidy: book.table.isTidy })
        .from(book.table);
    const described = rows.map((row) => `${userName(row.owner)} ${String(row.isTidy)}`).toSorted();
    expect([tidied, auditedTidy, described]).toEqual([
        { count: 2 },
        ["shelf.tidy"],
        ["frank true", "frank true", "grace false"],
    ]);

    // match user-1's books by their owner
    const owner = principal.user.reference(Scope.universe.id, users.frank);
    expect(await call(book, "tidyAll", { where: { owner }, isTidy: false })).toEqual({ count: 2 });
});

test("invoke as the space", async () => {
    // run in a world of its own, recording its spans
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(shelfDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([
            book,
            shelf,
            // mark issued slips on the server when the base type is invoked
            slip.implement({
                methods: {
                    issue: (call, next) =>
                        next(
                            call.with({
                                input: { ...call.input, shelf: `${call.input["shelf"]}!` },
                            }),
                        ),
                },
            }),
        ]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: book.package,
        },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const run = <Object extends typeof shelf | typeof slip, Name extends CallableName<Object>>(
        object: Object,
        name: Name,
        input: NoInfer<RequestInput<Object, Name>>,
    ) =>
        request(
            store,
            object,
            name,
            spaceId,
            { requestId: RequestId.create(world), ...input },
            context,
        );

    // lend a book to user-2, issuing and closing a slip user-1 may not write, and refuse user-1 issuing one
    const home = await run(shelf, "create", { name: "home" });
    const lent = await run(shelf, "lend", { id: home.id, borrower: users.grace });
    const before = await Recording.read(simulation.telemetry);
    const forged = await refusal(run(shelf, "forge", { id: home.id, borrower: users.grace }));
    const rows = await storage.database
        .select({
            id: slip.table.id,
            borrower: slip.table.borrowerId,
            shelf: slip.table.shelf,
            isReturned: slip.table.isReturned,
        })
        .from(slip.table);

    // read the refusals the calls recorded
    const { spans } = (await Recording.read(simulation.telemetry)).since(before);
    const refused = spans
        .filter((span) => span.attributes["destack.authorization.permitted"] === false)
        .map((span) => [
            span.attributes["destack.authorization.permission"],
            span.attributes["destack.authorization.target"],
            span.attributes["destack.authorization.scopes"],
        ]);

    // refuse a client pushing a method left out of its routes
    const mutationId = RequestId.create(world);
    const pushed = createRouterClient(
        { store: store.procedures() },
        { context: context },
    ).store.push({
        scope: spaceId,
        isQueued: true,
        mutations: [
            {
                id: mutationId,
                calls: [
                    {
                        type: slip.typeReference,
                        method: "issue",
                        release: slip.package.version,
                        edition: 1,
                        input: { borrower: users.frank, shelf: "home" },
                    },
                ],
            },
        ],
    });

    // record the hidden slip's refusal
    expect(refused).toEqual([["issue", `slip/${spaceId}`, [spaceId, Scope.universe.id]]]);

    // hide the space's methods from the routes and from pushes, routing only the slips' reads
    expect([rows, forged, Object.keys(slip.procedures), (await pushed).outcomes]).toEqual([
        [{ id: lent.slip, borrower: users.grace, shelf: "home!", isReturned: true }],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", "slip not found"],
        ["get", "list"],
        [
            {
                id: mutationId,
                outcome: {
                    error: {
                        code: "BAD_REQUEST",
                        reason: "METHOD_INVALID",
                        domain: "@destack/object",
                        message: "'mutating' method 'slip.issue' is invalid: unknown",
                    },
                },
            },
        ],
    ]);
});

test("validate invoked input", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(shelfDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([book, shelf, slip]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: book.package },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const home = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [shelf.call("create", { spaceId, name: "home" })],
        })
        .then(([written]) => written);

    // refuse a page of no books, and an invoked creation on an unnamed shelf, as callers see it
    expect([
        await reported(
            store.query(context.access(), book.call("list", { spaceId, limit: 0 })),
            world,
        ),
        await reported(
            store
                .mutate(context.access(), {
                    id: RequestId.create(world),
                    calls: [shelf.call("misfile", { spaceId, id: home.id })],
                })
                .then(([written]) => written),
            world,
        ),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: limit: too small: expected number to be >=1",
        ],
        [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: shelf: too small: expected string to have >=1 characters",
        ],
    ]);
});
