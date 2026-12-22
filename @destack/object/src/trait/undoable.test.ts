import { principal } from "@destack/access";
import { sql } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { userContext, users } from "../../tests/fixture/user.ts";
import { defineObject, definePackage, field } from "../index.ts";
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
    }),
);

/** A certificate, which people correct and never delete. */
const certificate = defineObject(
    {
        name: "certificate",
        plural: "certificates",
        title: t`${plural(argument("count"), { one: "certificate", other: "certificates" })}`,
        scope: space,
        access: { permissions: ["read", "write"] },
        fields: { note: field.string() },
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

test("log the steps of calls undo takes back alone", async () => {
    // write one reading by hand, import another and append a third
    await using objects = await TestObjectStore.open({
        packages: [meterPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000340"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(meterPackage);
    const spaceId = objects.scope;
    await client.reading.create({ spaceId, note: "by hand" });
    await client.reading.import({ spaceId, note: "imported" });
    await client.reading.append({ spaceId, items: [{ note: "measured" }] });

    // read the notes the log remembers for undo
    const rows = await objects.store.database.all(
        sql`SELECT steps FROM ${sql.relation("__destack_log")} WHERE request IS NOT NULL ORDER BY sequence`,
    );
    const steps = schema.array(
        schema.looseObject({ input: schema.looseObject({ note: schema.string() }) }),
    );
    const notes = rows.map((row) => {
        const stored = row["steps"];
        const read: unknown = typeof stored === "string" ? JSON.parse(stored) : stored;

        return steps.parse(read).map(({ input }) => input.note);
    });
    expect(notes).toEqual([["by hand"], [], []]);
});

test("refuse an undo that takes nothing back", async () => {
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
            `cannot undo request '${request}': it left nothing to take back`,
        ],
        ["signed"],
    ]);
});
