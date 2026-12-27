import { principal } from "@destack/access";
import { sql } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { userContext, users } from "../../tests/fixture/user.ts";
import { defineHandler, defineObject, definePackage, field } from "../index.ts";
import { testIdentity, TestObjectStore } from "../test/index.ts";
import { space } from "../test/space.ts";

/** A reading of a meter, which people write by hand or a machine imports for good. */
const reading = defineObject(
    {
        name: "reading",
        plural: "readings",
        title: t`${plural(argument("count"), { one: "reading", other: "readings" })}`,
        scope: space,
        access: { permissions: ["read", "write"] },
        fields: { note: field.string() },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        import: method.create({ permission: "write", isUndoable: false }),
        append: method.createMany({ permission: "write", fields: ["note"], isUndoable: false }),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
        publish: method.mutation({
            title: t.context("action")`Publish`,
            permission: "write",
            target: "scope",
            input: schema.object({ note: schema.string() }),
            output: schema.null(),
        }),
    }),
);

/** A certificate, which people correct, revoke for good and never delete. */
const certificate = defineObject(
    {
        name: "certificate",
        plural: "certificates",
        title: t`${plural(argument("count"), { one: "certificate", other: "certificates" })}`,
        scope: space,
        access: { permissions: ["read", "write"] },
        fields: {
            note: field.string(),
            status: field.state({
                initial: "valid",
                final: ["revoked"],
                transitions: { revoke: { from: ["valid"], to: "revoked", permission: "write" } },
            }),
        },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** The package with the certificates. */
const certificatePackage = definePackage({ ...testIdentity, objects: [certificate] });

/** The package with the readings. */
const meterPackage = definePackage({ ...testIdentity, objects: [reading] });

/** The code publishing a reading, which creates it. */
const publishing = defineHandler(
    reading,
    {
        publish: async (context) => {
            const { note } = context.input;
            await context.mutate(context.caller, [reading.call("create", { note })]);

            return null;
        },
    },
    { package: reading.package },
);

test("log the steps of calls undo takes back alone", async () => {
    // write one reading by hand, import another, append a third and publish a fourth, which creates it
    await using objects = await TestObjectStore.open({
        packages: [meterPackage],
        handlers: [publishing],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000340"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(meterPackage);
    const spaceId = objects.scope;
    await client.reading.create({ spaceId, note: "by hand" });
    await client.reading.import({ spaceId, note: "imported" });
    await client.reading.append({ spaceId, items: [{ note: "measured" }] });
    await client.reading.publish({ spaceId, note: "published" });

    // read the steps the log remembers of each call
    const rows = await objects.store.database.all(
        sql`SELECT steps FROM ${sql.relation("__destack_log")} WHERE request IS NOT NULL ORDER BY sequence`,
    );
    const steps = schema.array(
        schema.array(schema.looseObject({ name: schema.string(), input: schema.jsonObject() })),
    );
    const logged = rows.map((row) => {
        const stored = row["steps"];
        const read: unknown = typeof stored === "string" ? JSON.parse(stored) : stored;

        return steps
            .parse(read)
            .map((called) => called.map(({ name, input }) => [name, input["note"] ?? null]));
    });
    expect(logged).toEqual([
        [[["create", "by hand"]]],
        [[["import", null]]],
        [[["append", null]]],
        [[["publish", null]]],
    ]);
});

test("refuse an undo of several calls whole where one has no inverse", async () => {
    // write a reading by hand and import another in one request
    await using objects = await TestObjectStore.open({
        packages: [meterPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000342"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment, scope: spaceId } = objects;
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const request = RequestId.create(environment);
    const calls = [
        reading.call("create", { spaceId, note: "by hand" }),
        reading.call("import", { spaceId, note: "imported" }),
    ];
    const created = await store.mutate(alice, { id: request, calls });

    // refuse the undo at either object, and leave both
    const ids = schema.array(schema.looseObject({ id: schema.string() })).parse(created);
    const undos = ids.map(({ id }) => reading.record("undo", { id, request }, spaceId));
    const answers = [];
    for (const undo of undos) {
        const id = RequestId.create(environment);
        answers.push(await refusal(store.mutate(alice, { id, calls: [undo] })));
    }
    const left = await store.database.snapshot().read(reading.table).findMany();
    expect([answers, left.map(({ note }) => note).toSorted()]).toEqual([
        [
            [
                "CONFLICT",
                "REQUEST_CONFLICT",
                `cannot undo request '${request}': 'reading.import' has no inverse`,
            ],
            ["NOT_FOUND", "REQUEST_NOT_FOUND", `request '${request}' not found`],
        ],
        ["by hand", "imported"],
    ]);
});

test("refuse an undo of several calls whole where one deletes for good", async () => {
    // write two readings, then correct one and delete the other in one request
    await using objects = await TestObjectStore.open({
        packages: [meterPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000344"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment, scope: spaceId } = objects;
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const creates = ["first", "second"].map((note) => reading.call("create", { spaceId, note }));
    const created = await store.mutate(alice, {
        id: RequestId.create(environment),
        calls: creates,
    });
    const [first, second] = schema
        .tuple([
            schema.looseObject({ id: schema.string() }),
            schema.looseObject({ id: schema.string() }),
        ])
        .parse(created);
    const request = RequestId.create(environment);
    const calls = [
        reading.record("update", { id: first.id, note: "corrected" }, spaceId),
        reading.record("delete", { id: second.id }, spaceId),
    ];
    await store.mutate(alice, { id: request, calls });

    // refuse the undo, and leave the correction
    const undo = reading.record("undo", { id: first.id, request }, spaceId);
    const refused = await refusal(
        store.mutate(alice, { id: RequestId.create(environment), calls: [undo] }),
    );
    const left = await store.database.snapshot().read(reading.table).findMany();
    expect([refused, left.map(({ note }) => note)]).toEqual([
        [
            "CONFLICT",
            "REQUEST_CONFLICT",
            `cannot undo request '${request}': 'reading.delete' is final`,
        ],
        ["corrected"],
    ]);
});

test("refuse an undo of a creation its type cannot delete", async () => {
    // write a certificate, which its type cannot delete
    const spaceId = "space-01996ab0-0000-7000-8000-000000000341";
    await using objects = await TestObjectStore.open({
        packages: [certificatePackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment } = objects;
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const request = RequestId.create(environment);
    const create = certificate.call("create", { spaceId, note: "signed" });
    const [created] = await store.mutate(alice, { id: request, calls: [create] });
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);

    // refuse the undo, and leave the certificate
    const undo = certificate.record("undo", { id, request }, spaceId);
    const refused = await refusal(
        store.mutate(alice, { id: RequestId.create(environment), calls: [undo] }),
    );
    const left = await store.database.snapshot().read(certificate.table).findMany();
    expect([refused, left.map(({ note }) => note)]).toEqual([
        [
            "CONFLICT",
            "REQUEST_CONFLICT",
            `cannot undo request '${request}': 'certificate.create' has no inverse`,
        ],
        ["signed"],
    ]);
});

test("refuse an undo of a state without a transition back whole", async () => {
    // write a certificate, then revoke it and correct its note in one request
    const spaceId = "space-01996ab0-0000-7000-8000-000000000343";
    await using objects = await TestObjectStore.open({
        packages: [certificatePackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment } = objects;
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const create = certificate.call("create", { spaceId, note: "signed" });
    const [created] = await store.mutate(alice, {
        id: RequestId.create(environment),
        calls: [create],
    });
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);
    const request = RequestId.create(environment);
    const calls = [
        certificate.record("update", { id, status: "revoked" }, spaceId),
        certificate.record("update", { id, note: "lost" }, spaceId),
    ];
    await store.mutate(alice, { id: request, calls });

    // refuse the undo, and leave the note it takes back first
    const undo = certificate.record("undo", { id, request }, spaceId);
    const refused = await refusal(
        store.mutate(alice, { id: RequestId.create(environment), calls: [undo] }),
    );
    const left = await store.database.snapshot().read(certificate.table).findMany();
    expect([
        refused,
        left.map(({ note, status }) => [note, status]),
        certificate.method("revoke").inverse,
    ]).toEqual([
        [
            "CONFLICT",
            "REQUEST_CONFLICT",
            `cannot undo request '${request}': 'certificate.update' is final`,
        ],
        [["lost", "revoked"]],
        undefined,
    ]);
});
