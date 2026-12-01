import { Table } from "@destack/db";
import { expect, refusal, test, onTestFinished, single } from "@destack/test";
import {
    ObjectError,
    CallEvent,
    defineAuditAction,
    journal,
    type JournalEntry,
    defineObject,
    field,
    tablesOf,
    audited,
} from "../index.ts";
import {
    AuditStorage,
    documentRename,
    rename,
    INTEGRATION,
    document,
} from "../../tests/fixture/journal.ts";
import { schema, present, Uuid } from "@destack/schema";
import { AuditRecorder } from "../server/index.ts";
import { RequestId, Scope } from "@destack/sync";
import {
    testSimulation,
    testEvents,
    serversOf,
    auditedCalls,
    TestObjectStore,
} from "../test/index.ts";
import { principal, relation } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { testCallKey } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";

test("record calls by scope", async () => {
    const storage = await AuditStorage.open();
    try {
        // record a call of a space
        const scope = schema
            .identifier("space")
            .parse("space-01996ab0-0000-7000-8000-000000000001");
        const recorder = new AuditRecorder(
            {
                ...INTEGRATION,
                package: documentRename.package,
                scope,
            },
            storage.journal,
        );
        const recorded = await recorder.record(undefined, documentRename, {
            ...rename,
            outcome: { kind: "success" },
        });

        // read it in the space's history and nowhere else
        expect([await storage.calls(scope), await storage.calls("universe")]).toEqual([
            [recorded],
            [],
        ]);
    } finally {
        await storage.close();
    }
});

test("commit and roll back with calls", async () => {
    let storage = await AuditStorage.open();
    try {
        // roll back application state and recorded calls together
        const failure = ObjectError.of(
            "CALL_INVALID",
            "call is invalid: the change must roll back",
        );
        await expect(
            storage.database.transaction(async (transaction) => {
                await transaction
                    .insert(document)
                    .values(
                        Table.completeRow(
                            document,
                            Table.values(document, { name: "rolled back" }),
                        ),
                    );
                await storage.recorder.record(transaction, documentRename, {
                    ...rename,
                    outcome: { kind: "success" },
                });
                throw failure;
            }),
        ).rejects.toBe(failure);
        expect(await storage.database.select().from(document)).toEqual([]);
        expect(await storage.calls("universe")).toEqual([]);

        // retain committed changes and calls across a restart
        const call = await storage.database.transaction(async (transaction) => {
            await transaction
                .insert(document)
                .values(Table.completeRow(document, Table.values(document, { name: "renamed" })));

            return storage.recorder.record(transaction, documentRename, {
                ...rename,
                outcome: { kind: "success" },
            });
        });
        storage = await storage.reopen();
        expect(await storage.database.select().from(document)).toEqual([{ name: "renamed" }]);
        expect(await storage.calls("universe")).toEqual([call]);
    } finally {
        await storage.close();
    }
});

test("record running then ended calls", async () => {
    let storage = await AuditStorage.open();
    try {
        // persist a prepared call only on append, with its outcome in the same record
        const running = storage.recorder.begin(documentRename, rename);
        expect(await journaled(storage)).toEqual([]);
        await storage.recorder.append(running);
        const finished = storage.recorder.finish(running, { kind: "success" });
        await storage.recorder.append(finished);
        storage = await storage.reopen();
        await storage.recorder.append(CallEvent.parse(JSON.parse(JSON.stringify(finished))));
        expect(await journaled(storage)).toEqual([finished]);

        // refuse a finished call with other contents
        expect(
            await refusal(
                storage.recorder.append({
                    ...finished,
                    execution: { ...finished.execution, details: { name: "different" } },
                }),
            ),
        ).toEqual([
            "PRECONDITION_FAILED",
            "CALL_BLOCKED",
            `cannot record call '${finished.execution.id}': it has conflicting contents`,
        ]);
    } finally {
        await storage.close();
    }
});

test("record reads as access calls", async () => {
    const storage = await AuditStorage.open();
    try {
        // read a document with its name from the value
        const value = await storage.recorder.read(
            documentRename,
            rename,
            async () => ({ name: "chosen" }),
            (renamed) => ({ name: renamed.name }),
        );
        const calls = await storage.calls("universe");
        expect([
            value,
            calls.map((call) => [
                call.execution.category,
                call.execution.outcome,
                call.execution.details,
            ]),
        ]).toEqual([{ name: "chosen" }, [["access", { kind: "success" }, { name: "chosen" }]]]);
    } finally {
        await storage.close();
    }
});

test("omit sensitive values", async () => {
    const storage = await AuditStorage.open();
    try {
        // declare a sign-in with a sensitive code and an account result
        const accountSignIn = defineAuditAction(
            {
                name: "account.signIn",
                target: documentRename.target,
                details: schema.object({
                    method: schema.string(),
                    code: schema.sensitive(schema.string()).exactOptional(),
                    account: schema
                        .object({ id: schema.string(), secret: schema.sensitive(schema.string()) })
                        .exactOptional(),
                }),
            },
            { package: documentRename.package },
        );

        // record the method in the running call's details
        const target = rename.target;
        const running = storage.recorder.begin(accountSignIn, {
            target,
            details: { method: "code", code: "123456" },
        });
        expect(running.execution.details).toEqual({ method: "code" });

        // record the account's identifier in the read's details
        const read = await storage.recorder.read(
            accountSignIn,
            { target, details: { method: "code" } },
            async () => ({ id: "account-2", secret: "hunter3" }),
            (account) => ({ method: "code", account }),
        );
        const calls = await storage.calls("universe");
        expect([read, calls.map((call) => call.execution.details)]).toEqual([
            { id: "account-2", secret: "hunter3" },
            [{ method: "code", account: { id: "account-2" } }],
        ]);
    } finally {
        await storage.close();
    }
});

test("replay derived requests by key", async () => {
    const storage = await AuditStorage.open();
    try {
        // record a call under a request derived for a key
        const now = storage.simulation.clock.now();
        const first = await RequestId.derive(
            now - 60_000,
            "trigger-1 event-1",
            storage.environment.crypto,
        );
        const later = await RequestId.derive(now, "trigger-1 event-1", storage.environment.crypto);
        const other = await RequestId.derive(now, "trigger-1 event-2", storage.environment.crypto);
        const request = { caller: "machine-1", position: 0, digest: "digest-1" };
        await storage.recorder.record(
            undefined,
            documentRename,
            { ...rename, outcome: { kind: "success", value: "renamed" } },
            "activity",
            { ...request, requestId: first },
        );

        // replay the key's later request, and run another key's
        const replayed = await Promise.all(
            [later, other].map((requestId) =>
                storage.journal.replay(
                    { caller: request.caller, scope: "universe", requestId },
                    request.digest,
                ),
            ),
        );
        expect(replayed).toEqual([["renamed"], undefined]);
    } finally {
        await storage.close();
    }
});

/** Read the calls the journal stores for replay, running or ended. */
async function journaled(storage: AuditStorage): Promise<JournalEntry[]> {
    const rows = await storage.database.select({ call: journal.call }).from(journal);

    return rows.map((row) => row.call);
}

/** The space with the lockers. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** A package hosting other packages' objects in its store. */
const HOST = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000f1",
    name: "@example/host",
    version: "2026.10.0",
});

/** Lockers with audited reads that record the disclosed version. */
const locker = defineObject(
    {
        name: "locker",
        plural: "lockers",
        title: t`${plural(argument("count"), { one: "Locker", other: "Lockers" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), version: field.integer() },
        access: {
            permissions: { read: relation("owner") },
        },
        traits: [audited({ reads: true })],
    },
    (method) => ({
        open: method.query({
            title: t`Open`,
            permission: "read",
            output: schema.object({ version: schema.number(), value: schema.string() }),
            audit: { details: schema.object({ version: schema.number() }) },
        }),
        /** Check the locker with an outside system, an audited external effect. */
        check: method.query({
            title: t`Check`,
            permission: "read",
            output: schema.object({ isLocked: schema.boolean() }),
            isAudited: true,
        }),
    }),
);

test("record a read's version", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { locker }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, SPACE_ID);
    const [row] = await database.transaction(
        async (transaction) =>
            await transaction
                .insert(locker.table)
                .values(
                    Table.completeRow(
                        locker.table,
                        Table.values(locker.table, {
                            id: schema.identifier("locker").parse(`locker-${Uuid.v7(world)}`),
                            scope: SPACE_ID,
                            owner: principal.user.reference(Scope.universe.id, users.owner),
                            version: 3,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                )
                .returning(),
    );

    // record each audited read as a call event
    const handled = locker.implement({
        methods: {
            open: async (opening) => ({ version: opening.target.version, value: "secret" }),
        },
    });
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([handled]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: locker.package,
        },
    });
    const context = userContext(users.owner, SPACE_ID, { environment: world });
    const { id } = present(row, "the inserted locker");

    // record the version in the result, never the value
    expect(
        await store.query(context.access(), handled.call("open", { spaceId: SPACE_ID, id })),
    ).toEqual({
        version: 3,
        value: "secret",
    });
    const recorded = await auditedCalls(database);
    expect(
        recorded.map((read) => [
            read.method,
            read.execution.category,
            read.execution.target,
            read.execution.details,
        ]),
    ).toEqual([["locker.open", "access", { type: "locker", id }, { version: 3 }]]);
});

test("record under the method's package", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the lockers from a store whose origin is another package
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { locker }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, SPACE_ID);
    const inserted = await database.transaction(
        async (transaction) =>
            await transaction
                .insert(locker.table)
                .values(
                    Table.completeRow(
                        locker.table,
                        Table.values(locker.table, {
                            id: schema.identifier("locker").parse(`locker-${Uuid.v7(world)}`),
                            scope: SPACE_ID,
                            owner: principal.user.reference(Scope.universe.id, users.owner),
                            version: 3,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                )
                .returning(),
    );
    const handled = locker.implement({
        methods: {
            open: async (opening) => ({ version: opening.target.version, value: "secret" }),
            check: async () => ({ isLocked: true }),
        },
    });
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, SPACE_ID), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([handled]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: HOST },
    });
    const context = userContext(users.owner, SPACE_ID, { environment: world });
    const { id } = single(inserted);

    // record the audited read and the audited external call under the lockers' package
    await store.query(context.access(), handled.call("open", { spaceId: SPACE_ID, id }));
    const checked = await store.query(
        context.access(),
        handled.call("check", { spaceId: SPACE_ID, id }),
    );
    const recorded = await auditedCalls(database);
    expect([
        checked,
        recorded.map((call) => [call.method, call.execution.context.package.id]),
    ]).toEqual([
        { isLocked: true },
        [
            ["locker.open", locker.package.id],
            ["locker.check", locker.package.id],
        ],
    ]);
});
