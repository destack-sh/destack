import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Scope } from "@destack/sync";
import { principal, relation, through } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import {
    revision,
    type CallableName,
    defineObject,
    field,
    type ObjectType,
    tablesOf,
    tracked,
    archivable,
    trashable,
} from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { testCallKey } from "@destack/object/test";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space containing the sprints. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000009");

/** A day in milliseconds, the series' step. */
const DAY = 86_400_000;

/** Sprints whose chores count and add up by their history. */
const sprint = defineObject(
    {
        name: "sprint",
        plural: "sprints",
        title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(),
            choreCount: field.rollup("count", "chores", {
                where: { status: { notIn: ["canceled"] } },
            }),
            doneCount: field.rollup("count", "chores", { where: { status: { in: ["done"] } } }),
            points: field.rollup("sum", "chores", {
                column: "estimate",
                where: { status: { notIn: ["canceled"] } },
            }),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
    }),
);

/** Chores planned into sprints, with history, a trash and an archive. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            sprint: field
                .reference(sprint, { delete: "keep" })
                .local()
                .optional()
                .inverse("chores"),
            status: field.enum(["todo", "done", "canceled"]),
            estimate: field.integer().optional(),
        },
        access: {
            permissions: { read: through("sprint", "read"), write: through("sprint", "write") },
        },
        traits: [
            tracked({ by: "write" }),
            trashable({ within: { days: 30 }, by: "write" }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** Serve sprints and chores in one space, calling at simulated times. */
async function serveSprints() {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");

    // store the sprints, chores and revisions in one database
    const objects = [revision, sprint, chore];
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [
                    objectPackage,
                    {
                        objects: Object.fromEntries(objects.map((object) => [object.name, object])),
                        tables: [],
                    },
                ],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // decide every call as Alice at the current time
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf(objects),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: revision.package },
        environment: world,
    });
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const sign = () =>
        userContext(users.alice, spaceId, { signal: controller.signal, environment: world });
    let context = sign();

    return {
        call: <Object extends ObjectType, Name extends CallableName<Object>>(
            object: Object,
            name: Name,
            input: NoInfer<RequestInput<Object, Name>>,
        ) => request(store, object, name, spaceId, input, context),
        at: async (time: number) => {
            await simulation.jump(time);
            context = sign();
        },
    };
}

test("read a rollup's series as its value at each step's end", async () => {
    // plan a sprint, then change its chores once a day
    const { call, at } = await serveSprints();
    const planned = await call(sprint, "create", { name: "Launch" });
    const other = await call(sprint, "create", { name: "Later" });
    const create = (estimate: number, into = planned.id) =>
        call(chore, "create", { sprint: { id: into }, status: "todo", estimate });
    const days: (() => Promise<unknown>)[] = [];
    let done = "";
    let moved = "";
    let canceled = "";
    let joined = "";
    days.push(async () => {
        done = (await create(3)).id;
        moved = (await create(5)).id;
        canceled = (await create(2)).id;
        joined = (await create(8, other.id)).id;
    });
    days.push(() => call(chore, "update", { id: done, status: "done" }));
    days.push(async () => {
        await call(chore, "update", { id: moved, sprint: { id: other.id } });
        await call(chore, "update", { id: joined, sprint: { id: planned.id } });
    });
    days.push(() => call(chore, "update", { id: canceled, status: "canceled" }));
    days.push(() => call(chore, "delete", { id: joined }));
    days.push(() => call(chore, "restore", { id: joined }));
    days.push(async () => {
        await call(chore, "archive", { id: done });
        await create(1);
    });
    days.push(() => call(chore, "update", { id: joined, status: "done", estimate: 13 }));

    // read the rollups each day after its changes, an hour into the day
    const live: { choreCount: number; doneCount: number; points: number | null }[] = [];
    for (const [index, change] of days.entries()) {
        await at(index * DAY + 3_600_000);
        await change();
        const read = await call(sprint, "get", { id: planned.id });
        live.push({
            choreCount: read.choreCount,
            doneCount: read.doneCount,
            points: read.points ?? null,
        });
    }

    // read each rollup's series a week later, one step a day, as the rollup read each day
    await at(days.length * DAY + 7 * DAY);
    const range = { id: planned.id, from: 0, before: days.length * DAY, step: DAY };
    for (const measure of ["choreCount", "doneCount", "points"] as const) {
        const read = await call(sprint, "series", { ...range, measure });
        const values = read.series.flatMap((each) => each.steps.map((step) => step.value));
        expect({ measure, values }).toEqual({
            measure,
            values: live.flatMap((each) => (each[measure] === null ? [] : [each[measure]])),
        });
    }
});

test("refuse a series of a field other than a rollup", async () => {
    // read a series of the sprint's name
    const { call } = await serveSprints();
    const planned = await call(sprint, "create", { name: "Launch" });
    const read = call(sprint, "series", {
        id: planned.id,
        measure: "name",
        from: 0,
        before: DAY,
        step: DAY,
    });

    expect(await refusal(read)).toEqual([
        "BAD_REQUEST",
        "READ_INVALID",
        "measure 'name' is invalid: not a rollup of sprint",
    ]);
});
