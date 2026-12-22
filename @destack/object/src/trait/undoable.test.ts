import { principal } from "@destack/access";
import { sql } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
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
