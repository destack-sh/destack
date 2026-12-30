import { principal, relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema, TimeZone } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { eq } from "@destack/db";
import { TaskGroup } from "@destack/environment";
import { TestDatabase } from "@destack/db/test";
import { DeviceReplica } from "../device/index.ts";
import { defineObject, definePackage, field, trashable } from "../index.ts";
import type { ObjectChange } from "./object.ts";
import { testIdentity, TestObjectStore, testSimulation } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";

/** Notes a stack may declare. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {
            owner: field.subject().caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["title"] }),
        list: method.list(),
    }),
);

/** The columns of a row a stack's declaration manages. */
const MANAGED = {
    managerInstallationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
    managerPackageId: schema
        .identifier("package")
        .parse("package-01996ab0-0000-7000-8000-000000000003"),
    managerName: "plan",
    detachedAt: null,
    detachedFields: [],
};

test("offer only what nothing manages, field by field", () => {
    // read a managed row, one with a detached field, a detached one, and one people made
    const row = { title: "Plan", ...MANAGED };
    const rows = [
        row,
        { ...row, detachedFields: ["title"] },
        { ...row, detachedAt: 1 },
        { ...row, managerInstallationId: null },
    ];
    const context = {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: TimeZone.parse("UTC") },
    };
    expect(
        rows.map((each) => ({
            title: note.isChangeable(each, { field: "title" }),
            settable: [note.isSettable("title", [each]), note.isSettable("title", [each, row])],
            deletion: note.isChangeable(each, { method: "delete" }),
            update: note.isChangeable(each, { method: "update" }),
            list: note.isChangeable(each, { method: "list" }),
            part: note.isChangeable(each, { field: "title.text" }),
            // stay in its own group of a board, or move to another
            moves: [note.allows(each, { title: "Plan" }), note.allows(each, { title: "Other" })],
            // offer the same whether a page knows the actions already or not
            offered: [[], [note.action("delete"), note.setter("title")]].map((known) =>
                note
                    .actions([each], known, context)
                    .map(({ name }) => name)
                    .filter((name) => /delete|title/iu.test(name)),
            ),
        })),
    ).toEqual([
        {
            title: false,
            settable: [false, false],
            deletion: false,
            update: false,
            list: true,
            part: false,
            moves: [true, false],
            offered: [[], []],
        },
        {
            title: true,
            settable: [true, false],
            deletion: false,
            update: true,
            list: true,
            part: true,
            moves: [true, true],
            offered: [["note.setTitle"], ["note.setTitle"]],
        },
        ...[1, 2].map(() => ({
            title: true,
            settable: [true, false],
            deletion: true,
            update: true,
            list: true,
            part: true,
            moves: [true, true],
            offered: [
                ["note.delete", "note.setTitle"],
                ["note.delete", "note.setTitle"],
            ],
        })),
    ]);
});

test("read the manager of a note on a device", async () => {
    // serve alice's note, and follow it on a device
    const notes = definePackage({ ...testIdentity, objects: [note] });
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const scoped = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000415");
    await using home = await TestObjectStore.open({
        packages: [notes],
        scope: scoped,
        owners: [caller],
        simulation: testSimulation(),
    });
    const { environment, scope } = home;
    const { id } = await home.as(users.alice).client(notes).note.create({
        spaceId: scope,
        title: "Plan",
    });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note },
        scope,
        caller,
        remote: home.as(users.alice).connect(notes, { scope }),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(() => tasks.close());
    const live = client.note.findMany().subscribe();
    onTestFinished(() => live.close());
    await live.ready;

    // read what alice may do before and after a declaration manages it, and once detached
    const read = async () => {
        const { permissions, manager } = await client
            .$permissions(note.reference(scope, id))
            .read();
        const isChangeable = (change: ObjectChange) => note.isChangeable(manager ?? {}, change);

        return {
            isWriter: permissions.includes("write"),
            manager,
            changeable: [isChangeable({ field: "title" }), isChangeable({ method: "delete" })],
        };
    };
    const free = { isWriter: true, manager: null, changeable: [true, true] };
    expect(await read()).toEqual(free);
    await home.database.transaction(
        async (transaction) =>
            await transaction.update(note.table).set(MANAGED).where(eq(note.table.id, id)),
    );
    const { managerInstallationId, detachedFields } = MANAGED;
    await expect.poll(read).toEqual({
        isWriter: true,
        manager: { managerInstallationId, managerObject: null, detachedFields },
        changeable: [false, false],
    });
    await home.database.transaction(
        async (transaction) =>
            await transaction
                .update(note.table)
                .set({ detachedAt: 1 })
                .where(eq(note.table.id, id)),
    );
    await expect.poll(read).toEqual(free);
});
