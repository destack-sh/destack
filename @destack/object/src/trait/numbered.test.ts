import { TaskGroup } from "@destack/environment";
import { isDeepStrictEqual } from "node:util";
import type { Environment } from "@destack/environment";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import { TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { type Identifier, present, schema } from "@destack/schema";
import { type ObjectConnection } from "../client/index.ts";
import { role } from "../access/index.ts";
import { DeviceReplica } from "../device/index.ts";
import {
    ObjectAppearance,
    defineObject,
    definePackage,
    field,
    nested,
    numbered,
    presentable,
    Numbered,
    trashable,
    shareable,
} from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";
import { argument, plural, t } from "@destack/locale";
import objectPackage from "../package.ts";

/** How long a device waits on the simulated clock for its replica to reach a value: a minute. */
const WAIT_MILLISECONDS = 60_000;

/** A team addressed by its key, such as TRK, its old keys resolving after a rename. */
const team = defineObject(
    {
        name: "team",
        plural: "teams",
        title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
        scope: space,
        key: { on: "key", renamed: "former" },
        fields: { key: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["key"] }),
    }),
);

/** A project with a key such as TRK or none, its parts nested in it. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        key: { on: "key", renamed: "former" },
        fields: { key: field.string(schema.string().min(1)).optional() },
        traits: [
            nested({ in: "self", optional: true, delete: "restrict", add: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["key"] }),
    }),
);

/** An issue, numbered across the space as TRK-214 after its project's nearest key, else ISS-214. */
const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
        scope: space,
        fields: {
            project: field.reference(project, { delete: "restrict" }).optional(),
            title: field.string(schema.string().min(1)),
        },
        traits: [
            numbered({ key: "project", defaultKey: "ISS", identifier: "live" }),
            trashable({ within: { days: 30 }, by: "manage", purge: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        createMany: method.createMany({ permission: "manage", fields: ["project", "title"] }),
        update: method.update({ permission: "manage", fields: ["project", "title"] }),
    }),
);

/** An order of a space, numbered from #1001. */
const order = defineObject(
    {
        name: "order",
        plural: "orders",
        title: t`${plural(argument("count"), { one: "order", other: "orders" })}`,
        scope: space,
        fields: { total: field.integer() },
        traits: [numbered({ start: 1001, identifier: "live", prefix: "#" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }), delete: method.delete() }),
);

/** A ticket per code, updated by a repeated create. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: { code: field.string(schema.string().min(1)), title: field.string() },
        constraints: { code: { kind: "index", on: ["scope", "code"], unique: true } },
        traits: [numbered({ identifier: "live", prefix: "#" }), shareable({})],
    },
    (method) => ({
        create: method.create({
            permission: "manage",
            onConflict: { key: "code", update: ["title"] },
        }),
    }),
);

/** A team's invoice, numbered once finalized, its identifier printed as issued. */
const invoice = defineObject(
    {
        name: "invoice",
        plural: "invoices",
        title: t`${plural(argument("count"), { one: "invoice", other: "invoices" })}`,
        scope: space,
        fields: {
            team: field.reference(team, { delete: "restrict" }),
            status: field.state({
                initial: "draft",
                final: [],
                transitions: {
                    finalize: { from: ["draft"], to: "open", permission: "manage" },
                },
            }),
        },
        traits: [
            numbered({ within: "team", at: "finalize", identifier: "frozen", prefix: "INV-" }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["team"] }),
        delete: method.delete({ permission: "manage" }),
    }),
);

/** Teams with their issues, invoices, orders and tickets, and the roles granting permissions. */
const issuesPackage = definePackage({
    ...testIdentity,
    objects: [
        ...Object.values(objectPackage.objects),
        team,
        project,
        issue,
        order,
        invoice,
        ticket,
    ],
});

test("number issues across the space, each reading its nearest key", async () => {
    // serve alice's tracker, and the engine with a part without a key
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000320"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const tracker = await client.project.create({ ...request(), key: "TRK" });
    const engine = await client.project.create({ ...request(), key: "ENG" });
    const perf = await client.project.create({
        ...request(),
        parent: project.reference(spaceId, engine.id),
    });
    const at = (id: string) => project.reference(spaceId, project.identifier(id));
    const create = (projectId: string, title: string) =>
        client.issue.create({ ...request(), project: at(projectId), title });

    // number two issues in the tracker and one in perf, then purge the tracker's last
    await create(tracker.id, "Sign-up");
    const usage = await create(tracker.id, "Usage page");
    await create(perf.id, "Sync");
    await client.issue.delete({ ...request(), id: usage.id });
    await client.issue.purge({ ...request(), id: usage.id });

    // number the next issue past the purged one, and two more at once
    const billing = await create(tracker.id, "Billing");
    await client.issue.createMany({
        ...request(),
        items: [
            { project: at(tracker.id), title: "Export" },
            { project: at(tracker.id), title: "Import" },
        ],
    });

    // move billing into perf, which keeps its number and reads the engine's key
    const moved = await client.issue.update({ ...request(), id: billing.id, project: at(perf.id) });
    const after = await create(tracker.id, "Search");

    // number an issue in a project without a key, and one in none, which read the default key
    const loose = await client.project.create({ ...request() });
    await create(loose.id, "Loose");
    await client.issue.create({ ...request(), title: "Inbox" });

    // read each identifier, and find issues by number, by key in any case and by a former key
    const reader = objects.database.snapshot();
    const identifiers = (await client.issue.findMany({ scope: spaceId })).map(
        (item) => item.identifier,
    );
    const titleOf = async (named: string) =>
        (await Numbered.find(issue, spaceId, named, reader))?.["title"];
    const found = await Promise.all(
        ["TRK-5", "ENG-4", "eng-4", "TRK-4", "4", "TRK-2", "TRK", "ENG-04"].map(titleOf),
    );

    // address billing by its number, and find it by that address, its former key and no other
    const addressed = [
        issue.address(moved),
        await issue.holder(reader, spaceId, "4"),
        await issue.holder(reader, spaceId, "TRK-4"),
        await issue.holder(reader, spaceId, "ISS-4"),
        await issue.holder(reader, spaceId, "TRK-3"),
        await issue.holder(reader, spaceId, "TRK-40"),
    ];
    const refused = await refusal(
        client.issue.update({ ...request(), id: "ISS-4", title: "Overwritten" }),
    );

    // rename the engine's key, which renames its issues' identifiers
    await client.project.update({ ...request(), id: engine.id, key: "EN" });
    const renamed = [
        (await client.issue.get({ scope: spaceId, id: moved.id })).identifier,
        await titleOf("EN-4"),
        await titleOf("ENG-4"),
        await titleOf("TRK-4"),
        await titleOf("trk-4"),
        (await client.project.get({ scope: spaceId, id: "ENG" })).key,
    ];

    expect({
        billing: billing.number,
        moved: moved.number,
        after: after.number,
        found,
        identifiers: identifiers
            .map((each) => present(each, "an issued identifier"))
            .toSorted((left, right) => left.localeCompare(right)),
        renamed,
        addressed,
        refused,
    }).toEqual({
        billing: 4,
        moved: 4,
        after: 7,
        found: [
            "Export",
            "Billing",
            "Billing",
            "Billing",
            "Billing",
            undefined,
            undefined,
            undefined,
        ],
        identifiers: ["ENG-3", "ENG-4", "ISS-8", "ISS-9", "TRK-1", "TRK-5", "TRK-6", "TRK-7"],
        renamed: ["EN-4", "Billing", "Billing", "Billing", "Billing", "EN"],
        addressed: ["4", billing.id, billing.id, undefined, undefined, undefined],
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", "issue 'ISS-4' not found"],
    });
});

test("rename a project of more issues than a condition has terms", async () => {
    // file an issue in alice's tracker
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000322"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const tracker = await client.project.create({ spaceId, key: "TRK" });
    const first = await client.issue.create({
        spaceId,
        project: project.reference(spaceId, tracker.id),
        title: "Export",
    });

    // write a thousand more like it, past the terms of one condition
    const { database } = objects;
    const rows = database.snapshot().read(issue.table);
    const filed = present(await rows.findFirst({ where: { id: first.id } }), "the filed issue");
    await database.commit(async (transaction) => {
        const numbers = Array.from({ length: 1_000 }, (_, index) => index + 2);
        await transaction.write(
            ...numbers.map((number) => ({
                table: issue.table,
                before: null,
                after: {
                    ...filed,
                    id: issue.identifier(
                        `${first.id.slice(0, -12)}${String(number).padStart(12, "0")}`,
                    ),
                    number,
                    identifier: `TRK-${number}`,
                },
            })),
        );
    });

    // rename the tracker's key, and find the last issue by its new and its former identifier
    await client.project.update({ spaceId, id: tracker.id, key: "TR" });
    const reader = database.snapshot();
    const found = await Promise.all(
        ["TR-1001", "TRK-1001"].map((named) => Numbered.find(issue, spaceId, named, reader)),
    );

    expect(found.map((each) => each?.["identifier"])).toEqual(["TR-1001", "TR-1001"]);
});

test("refuse moving an issue into a missing project", async () => {
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000321"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const tracker = await client.project.create({ spaceId, key: "TRK" });
    const filed = await client.issue.create({
        spaceId,
        project: project.reference(spaceId, tracker.id),
        title: "Export",
    });

    // refuse the missing project as the write does
    const missing = "project-01996ab0-0000-7000-8000-0000000003ff";
    const moved = client.issue.update({
        spaceId,
        id: filed.id,
        project: project.reference(spaceId, missing),
    });

    expect(await refusal(moved)).toEqual([
        "NOT_FOUND",
        "REFERENCE_NOT_FOUND",
        `project '${missing}' not found`,
    ]);
});

test("find teams by identifier, key and former key", async () => {
    // serve alice's teams, then rename the tracker
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000321"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const tracker = await client.team.create({ spaceId, key: "TRK" });
    await client.team.update({ spaceId, id: tracker.id, key: "TR" });

    // find the tracker by each value that names it, and nothing by an unknown key
    const reader = objects.database.snapshot();
    const found = await Promise.all(
        [tracker.id, "TR", "TRK", "ENG"].map((value) => team.find(reader, value)),
    );

    const held = { scope: spaceId, id: tracker.id };
    expect(found).toEqual([held, held, held, undefined]);
});

test("store a reference as an identifier alone", () => {
    // accept a key at the input, which the column refuses
    const { json } = present(issue.table[TABLE].columns["projectId"], "the column").definition;
    const schemas = [project.addressSchema, json];
    const accepted = ["project-01996ab0-0000-7000-8000-000000000001", "TRK"].map((value) =>
        schemas.map((each) => each.safeParse(value).success),
    );
    expect(accepted).toEqual([
        [true, true],
        [true, false],
    ]);
});

test("read a typed key in either case", () => {
    // key a goal by capitals, beside a team whose key takes any text
    const goal = defineObject({
        name: "goal",
        plural: "goals",
        title: t`${plural(argument("count"), { one: "goal", other: "goals" })}`,
        scope: space,
        key: { on: "key" },
        fields: { key: field.string(schema.string().regex(/^[A-Z]+$/u)) },
        traits: [shareable({})],
    });

    // expect a goal's key in capitals, a team's as typed, and none for other words
    expect([
        goal.parseAddress("launch"),
        goal.parseAddress("LAUNCH"),
        goal.parseAddress("launch day"),
        team.parseAddress("trk"),
    ]).toEqual(["LAUNCH", "LAUNCH", undefined, "trk"]);
});

test("keep imported numbers", async () => {
    // serve alice's tracker team
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000321"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const tracker = await client.project.create({ ...request(), key: "TRK" });
    const create = (title: string, number?: number) =>
        client.issue.create({
            ...request(),
            project: project.reference(tracker.scope, tracker.id),
            title,
            ...(number === undefined ? {} : { number }),
        });

    // import issue 214, then one at 120 below it, and create two after them
    const imported = [await create("Usage page", 214), await create("Billing", 120)];
    const created = [await create("Export"), await create("Import")];
    const taken = await refusal(create("Search", 120));

    // let bob plan issues in the space without assigning numbers, and refuse his number
    const scoped = () => ({ scope: spaceId });
    const planner = await client.role.create({
        ...scoped(),
        name: "planner",
        description: "Plans issues",
        permissions: [issue.permission("manage")],
    });
    await client.relationship.create({
        object: space.reference(Scope.universe.id, spaceId),
        role: role.reference(planner.scope, planner.id),
        subject: principal.user.reference(Scope.universe.id, users.bob),
    });
    const bob = objects.as(users.bob).client(issuesPackage);
    const planned = (number?: number) =>
        bob.issue.create({
            ...request(),
            project: project.reference(tracker.scope, tracker.id),
            title: "Plan",
            ...(number === undefined ? {} : { number }),
        });
    const assigned = await refusal(planned(300));
    const unassigned = await planned();

    expect({
        numbers: [...imported, ...created].map((item) => [item.title, item.number]),
        taken,
        assigned,
        bob: unassigned.number,
    }).toEqual({
        numbers: [
            ["Usage page", 214],
            ["Billing", 120],
            ["Export", 215],
            ["Import", 216],
        ],
        taken: [
            "CONFLICT",
            "OBJECT_EXISTS",
            "'issue' with the same 'scope and number' already exists",
        ],
        assigned: ["FORBIDDEN", "FIELD_DENIED", "field 'number' is forbidden: not writable"],
        bob: 217,
    });
});

test("number orders from 1001", async () => {
    // serve alice's space, and take three orders
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000322"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const orders = [
        await client.order.create({ ...request(), total: 40 }),
        await client.order.create({ ...request(), total: 75 }),
    ];

    // read their identifiers, and find the second by its own
    const reader = objects.database.snapshot();
    const identifiers = orders.map((each) => each.identifier);
    const found = await Numbered.find(order, spaceId, "#1002", reader);

    expect({ identifiers, found: found?.["total"] }).toEqual({
        identifiers: ["#1001", "#1002"],
        found: 75,
    });
});

test("number an upserted ticket once", async () => {
    // serve alice's space and raise three tickets, two with one code
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000323"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const raise = (code: string, title: string) => client.ticket.create({ spaceId, code, title });
    const first = await raise("disk", "Disk full");
    const again = await raise("disk", "Disk still full");
    const second = await raise("cpu", "CPU hot");

    // number the upsert as its first ticket, and the next ticket without a gap
    expect(
        [first, again, second].map((each) => [each.id === first.id, each.number, each.title]),
    ).toEqual([
        [true, 1, "Disk full"],
        [true, 1, "Disk still full"],
        [false, 2, "CPU hot"],
    ]);
});

test("number invoices on finalize", async () => {
    // serve alice's ACME team with two draft invoices, and delete one
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000323"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(issuesPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const acme = await client.team.create({ ...request(), key: "ACME" });
    const other = await client.team.create({ ...request(), key: "OTHER" });
    const kept = await client.invoice.create({
        ...request(),
        team: team.reference(acme.scope, acme.id),
    });
    const dropped = await client.invoice.create({
        ...request(),
        team: team.reference(acme.scope, acme.id),
    });
    await client.invoice.delete({ ...request(), id: dropped.id });

    // finalize the kept one, then rename the team and try to move the invoice
    const finalized = await client.invoice.finalize({ ...request(), id: kept.id });
    await client.team.update({ ...request(), id: acme.id, key: "ACMECO" });
    const moved = await refusal(
        client.invoice.update({
            ...request(),
            id: kept.id,
            team: team.reference(other.scope, other.id),
        }),
    );
    const reader = objects.database.snapshot();

    expect({
        draft: [kept.number, kept.identifier],
        finalized: [finalized.number, finalized.identifier],
        found: (await Numbered.find(invoice, spaceId, "INV-ACME-1", reader))?.["id"],
        moved,
    }).toEqual({
        draft: [null, null],
        finalized: [1, "INV-ACME-1"],
        found: kept.id,
        moved: [
            "PRECONDITION_FAILED",
            "OBJECT_BLOCKED",
            "cannot move invoice: its identifier is frozen",
        ],
    });
});

test("number device-created orders", async () => {
    // serve alice's space, and open two of her devices offline
    await using objects = await TestObjectStore.open({
        packages: [issuesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000324"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const connection = () => objects.as(users.alice).connect(issuesPackage);
    const laptop = await openDevice(objects.environment, objects.scope, users.alice, connection());
    const phone = await openDevice(objects.environment, objects.scope, users.alice, connection());

    // create an order on each, unnumbered while predicted
    const first = laptop.client.order.create({ total: 40 });
    const second = phone.client.order.create({ total: 75 });
    await Promise.all([first.predicted, second.predicted]);
    const predicted = [await laptop.numbers(), await phone.numbers()];

    // go online, the laptop first, and read both devices once each has both orders
    laptop.online();
    await first;
    phone.online();
    await second;
    const confirmed: (readonly [number, number | null])[] = [
        [40, 1001],
        [75, 1002],
    ];
    await laptop.waitFor(confirmed);
    await phone.waitFor(confirmed);

    // undo the laptop's creation, then create another order, which takes no number again
    await laptop.client.$undoStack.undo();
    await laptop.client.order.create({ total: 20 });

    expect({ predicted, recreated: await laptop.numbers() }).toEqual({
        predicted: [[[40, null]], [[75, null]]],
        recreated: [
            [20, 1003],
            [75, 1002],
        ],
    });
});

test("refuse invalid numbering", () => {
    // declare issues numbered within an optional team, and issues moved between teams in bulk
    expect([
        refusalOf(() => declareTicket({ optional: true }, "update")),
        refusalOf(() => declareTicket({ optional: false }, "updateMany")),
        refusalOf(() => declareTicket({ optional: false }, "update")),
    ]).toEqual([
        "object 'ticket' numbers within 'teamId', which every object must have",
        "object ticket numbers within 'teamId', so it cannot apply many updates to it at once",
        "declared",
    ]);
});

/** Declare tickets numbered within a team, moved one at a time or in bulk. */
function declareTicket(within: { optional: boolean }, methods: "update" | "updateMany") {
    return defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
            scope: space,
            fields: {
                team: within.optional
                    ? field.reference(team, { delete: "restrict" }).optional()
                    : field.reference(team, { delete: "restrict" }),
                title: field.string(),
            },
            traits: [numbered({ within: "team" }), shareable({})],
        },
        (method) =>
            methods === "update"
                ? { update: method.update({ permission: "manage", fields: ["team"] }) }
                : {
                      move: method.updateMany({
                          permission: "manage",
                          fields: ["team"],
                          match: ["title"],
                      }),
                  },
    ).requireValid();
}

/** Read the message a declaration throws. */
function refusalOf(declare: () => unknown): string {
    try {
        declare();

        return "declared";
    } catch (error) {
        return error instanceof TypeError ? error.message : "not a type error";
    }
}

/** Open a user's device replicating a space's orders, offline until it goes online. */
async function openDevice(
    world: Environment,
    scope: string,
    user: Identifier<"user">,
    remote: ObjectConnection,
) {
    // create the local database and replicate the space's orders in it
    const storage = await TestDatabase.create(DeviceReplica.tables({ order }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(storage.database, scope, { order });
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects: { order },
        scope,
        caller: principal.user.reference("universe", user),
        remote,
    });
    client.order.findMany().subscribe();
    const tasks = new TaskGroup();
    onTestFinished(async () => {
        await tasks.close();
        await storage.close();
    });

    // read the device's orders by total with their numbers, null until the store numbers one
    const numbers = async () =>
        (
            await client.$database
                .select({ total: order.table.total, number: order.table.number })
                .from(order.table)
        )
            .map((row) => [row.total, row.number] as const)
            .toSorted((left, right) => left[0] - right[0]);

    return {
        client,
        numbers,
        online: () => {
            tasks.run((signal) => client.$push(signal));
            tasks.run((signal) => client.$follow(signal));
        },
        waitFor: async (expected: readonly (readonly [number, number | null])[]) => {
            const isReached = async () => isDeepStrictEqual(await numbers(), expected);
            await client.$database.log.waitUntil(isReached, world.clock.timeout(WAIT_MILLISECONDS));
        },
    };
}

test("read the public identifier", () => {
    expect({
        issue: ObjectAppearance.identifier(issue, {
            id: "issue-1",
            number: 214,
            identifier: "TRK-214",
        }),
        order: ObjectAppearance.identifier(order, {
            id: "order-1",
            number: 1001,
            identifier: "#1001",
        }),
        invoice: ObjectAppearance.identifier(invoice, {
            id: "invoice-1",
            number: 7,
            identifier: "INV-TRK-7",
        }),
        draft: ObjectAppearance.identifier(invoice, { id: "invoice-2", number: null }),
    }).toEqual({ issue: "TRK-214", order: "#1001", invoice: "INV-TRK-7", draft: "invoice-2" });
});

test("mark a bare number with #", () => {
    // declare campaigns numbered without a prefix or key
    const campaign = defineObject({
        name: "campaign",
        plural: "campaigns",
        title: t`${plural(argument("count"), { one: "campaign", other: "campaigns" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [numbered(), presentable({ title: "title" })],
    });

    expect({
        shown: ObjectAppearance.identifier(campaign, { id: "campaign-1", number: 12 }),
        marked: Numbered.parse(campaign, "#12"),
        bare: Numbered.parse(campaign, "12"),
        other: Numbered.parse(campaign, "x12"),
        keyed: Numbered.parse(campaign, "CARD-12"),
    }).toEqual({ shown: "#12", marked: 12, bare: 12, other: undefined, keyed: undefined });
});

test("keep a key on the face", () => {
    // declare presentable tickets keyed by their project
    const keyed = defineObject({
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: {
            project: field.reference(project, { delete: "restrict" }).optional(),
            title: field.string(),
            note: field.string(),
        },
        traits: [
            numbered({ key: "project", defaultKey: "TCK", identifier: "frozen" }),
            presentable({ title: "title" }),
        ],
    });

    // guard the note alone, leaving the number, identifier, key and title readable
    const fields = ["number", "identifier", "project", "title", "note"];
    expect(fields.filter((name) => name in keyed.guards)).toEqual(["note"]);
});
