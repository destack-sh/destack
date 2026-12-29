import { principal } from "@destack/access";
import { TaskGroup } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { defineObject, definePackage, expiring, field, shareable } from "../index.ts";
import { METHOD_KINDS } from "../method/kind.ts";
import { ObjectLifecycle, type ObjectPhase } from "./lifecycle.ts";
import objectPackage from "../package.ts";
import { DeviceReplica } from "../device/index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** A day in milliseconds. */
const DAY = 24 * 60 * 60 * 1000;

/** Vouchers that expire a week after they are made. */
const voucher = defineObject(
    {
        name: "voucher",
        plural: "vouchers",
        title: t`${plural(argument("count"), { one: "voucher", other: "vouchers" })}`,
        scope: [principal.space],
        fields: { code: field.string() },
        traits: [expiring([{ after: { days: 7 }, from: "createdAt" }]), shareable({})],
    },
    (method) => ({ create: method.create(), get: method.get() }),
);

/** Vouchers, beside this package's own objects. */
const vouchersPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), voucher],
});

test("allow methods by phase", () => {
    // list the kinds each phase allows from outside the package, as reads and as writes
    const { lifecycle } = objectPackage.objects.revision;
    const phases: ObjectPhase[] = [
        "deleting",
        "trashed",
        "expired",
        "suspended",
        "archived",
        "template",
        "live",
    ];
    const allowed = (phase: ObjectPhase, mutates: boolean) =>
        METHOD_KINDS.filter((kind) => lifecycle.allows({ kind, mutates }, phase));
    const matrix = phases.map((phase) => ({
        phase,
        reads: allowed(phase, false),
        writes: allowed(phase, true),
        isParent: lifecycle.allowsChild(phase),
    }));

    // allow every kind but those that only the trash and the archive have elsewhere
    const others = METHOD_KINDS.filter((kind) => !["restore", "purge", "unarchive"].includes(kind));
    const trash = ["get", "restore", "purge", "revert"];
    expect(matrix).toEqual([
        {
            phase: "deleting",
            reads: METHOD_KINDS,
            writes: others.filter((kind) => kind !== "delete"),
            isParent: false,
        },
        { phase: "trashed", reads: trash, writes: trash, isParent: false },
        { phase: "expired", reads: [], writes: [], isParent: false },
        { phase: "suspended", reads: METHOD_KINDS, writes: others, isParent: true },
        {
            phase: "archived",
            reads: METHOD_KINDS,
            writes: ["delete", "unarchive", "revert"],
            isParent: false,
        },
        {
            phase: "template",
            reads: METHOD_KINDS,
            writes: ["update", "delete", "move", "edit", "replace", "splice"],
            isParent: true,
        },
        { phase: "live", reads: METHOD_KINDS, writes: others, isParent: true },
    ]);
});

test("list the kinds leaving each phase and lock its objects", () => {
    // read a trashable, archivable type's phases with a row in each
    const lifecycle = new ObjectLifecycle(
        { trashable: { within: { days: 30 }, by: "write" }, archivable: { by: "write" } },
        [],
        () => voucher.table,
    );
    const rows: readonly [ObjectPhase, Readonly<Record<string, unknown>>][] = [
        ["trashed", { deletedAt: 0 }],
        ["archived", { archivedAt: 0 }],
        ["live", {}],
    ];
    const read = rows.map(([phase, row]) => ({
        phase: lifecycle.phase(row, DAY),
        exits: lifecycle.exits(phase),
        isLocked: lifecycle.isLocked(row, DAY),
    }));

    // leave the trash by restore or purge and the archive by unarchive, editing only live objects
    expect(read).toEqual([
        { phase: "trashed", exits: ["restore", "purge"], isLocked: true },
        { phase: "archived", exits: ["unarchive"], isLocked: true },
        { phase: "live", exits: [], isLocked: false },
    ]);
});

test("tell a deletion that waits from a row in the trash", () => {
    // read a type with a finalizer, one with a trash and one with neither
    const rows = [{ deletedAt: 0 }, { deletedAt: null }, {}];
    const trash = { trashable: { within: { days: 30 }, by: "write" } } as const;
    const lifecycles = [
        new ObjectLifecycle({}, ["revoke"], () => voucher.table),
        new ObjectLifecycle(trash, [], () => voucher.table),
        new ObjectLifecycle({}, [], () => voucher.table),
    ];
    expect(lifecycles.map((each) => rows.map((row) => each.isDeleting(row)))).toEqual([
        [true, false, false],
        [false, false, false],
        [false, false, false],
    ]);
});

test("expire stored rows and client rows by a rule's condition", () => {
    // expire the closed papers of one owner, a week after they were due
    const owner = principal.user.reference(Scope.universe.id, users.alice);
    const paper = defineObject(
        {
            name: "paper",
            plural: "papers",
            title: t`${plural(argument("count"), { one: "paper", other: "papers" })}`,
            scope: [principal.space],
            fields: {
                owner: field.subject(),
                dueAt: field.time(),
                closedAt: field.time().optional(),
            },
            traits: [
                expiring([
                    {
                        after: { days: 7 },
                        from: "dueAt",
                        where: { owner: { id: owner.id }, closedAt: { gte: DAY } },
                    },
                ]),
            ],
        },
        (method) => ({ create: method.create() }),
    );

    // decide each row as its table stores it, as a call reads it, and as a client has it
    const other = principal.user.reference(Scope.universe.id, users.bob);
    const papers = [
        { owner, dueAt: 0, closedAt: DAY },
        { owner, dueAt: 0, closedAt: 0 },
        { owner, dueAt: 0, closedAt: null },
        { owner: other, dueAt: 0, closedAt: DAY },
        { owner, dueAt: 2 * DAY, closedAt: DAY },
    ];
    const phases = papers.map((record) => {
        const stored = Table.values(paper.table, record);
        const shown = Table.json(paper.table, record);

        return [stored, record, shown].map((row) => paper.lifecycle.phase(row, 8 * DAY));
    });
    expect(phases).toEqual([
        ["expired", "expired", "expired"],
        ["live", "live", "live"],
        ["live", "live", "live"],
        ["live", "live", "live"],
        ["live", "live", "live"],
    ]);
});

test("remove an expired object from reads and live queries", async () => {
    // serve alice's space with one voucher, followed live by her device
    await using objects = await TestObjectStore.open({
        packages: [vouchersPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const scope = objects.scope;
    const client = objects.as(users.alice).client(vouchersPackage);
    const sent = await client.voucher.create({ scope, code: "WELCOME" });
    const local = await TestDatabase.create(DeviceReplica.tables({ voucher }), {
        environment: objects.store.environment,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, scope, { voucher });
    const device = await DeviceReplica.open({
        environment: objects.store.environment,
        database: local.database,
        objects: { voucher },
        scope,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        remote: objects.as(users.alice).connect(vouchersPackage, { scope }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
    });
    const query = device.voucher.findMany().subscribe();
    onTestFinished(() => query.close());
    const codes = async () => (await query.read()).map((row) => row.code);
    await query.ready;
    await expect.poll(codes).toEqual(["WELCOME"]);

    // read it within its week, then pass the week
    const before = (await client.voucher.findMany({ scope })).map((row) => row.code);
    const { simulation } = objects;
    await simulation.jump(simulation.clock.now() + 8 * DAY);

    // find it removed at its expiry from a list, a get and the live query
    expect({
        before,
        after: (await client.voucher.findMany({ scope })).map((row) => row.code),
        get: await refusal(client.voucher.get({ scope, id: sent.id })),
    }).toEqual({
        before: ["WELCOME"],
        after: [],
        get: ["NOT_FOUND", "OBJECT_NOT_FOUND", `voucher '${sent.id}' not found`],
    });
    await expect.poll(codes).toEqual([]);
});
