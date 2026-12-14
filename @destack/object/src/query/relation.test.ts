import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { argument, plural, t } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { device } from "../object/device.ts";
import { RelationGraph } from "./query.ts";
import objectPackage from "../package.ts";
import { note } from "../../tests/fixture/approval.ts";
import { TABLE } from "@destack/db";
import { testSimulation } from "../test/index.ts";

/** The permissions of a device's own objects. */
const access = {
    permissions: {
        read: through("device", "use"),
        create: through("device", "use"),
        write: through("device", "use"),
    },
};

/** A device's tasks. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: device,
        storage: "local",
        fields: { title: field.string() },
        access,
    },
    (method) => ({ create: method.create() }),
);

/** A device's labels. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "Label", other: "Labels" })}`,
        scope: device,
        storage: "local",
        fields: { name: field.string() },
        access,
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** The labels on each task, joining tasks and labels to each other. */
const taskLabel = defineObject(
    {
        name: "task-label",
        plural: "taskLabels",
        title: t`${plural(argument("count"), { one: "Task label", other: "Task labels" })}`,
        scope: device,
        storage: "local",
        isJunction: true,
        fields: { task: field.reference(task), label: field.reference(label) },
        access,
    },
    (method) => ({ create: method.create() }),
);

test("relate joined types", async () => {
    // label one task urgent and blocked, and another urgent
    const client = await openClient();
    const write = client.$collection(taskLabel);
    const [ship, plan] = [
        await client.task.create({ title: "Ship" }).predicted,
        await client.task.create({ title: "Plan" }).predicted,
    ];
    const [urgent, blocked] = [
        await client.label.create({ name: "urgent" }).predicted,
        await client.label.create({ name: "blocked" }).predicted,
    ];
    const pair = (one: typeof ship, other: typeof urgent) => ({
        task: task.reference(one.scope, one.id),
        label: label.reference(other.scope, other.id),
    });
    await write.create(pair(ship, urgent)).predicted;
    await write.create(pair(ship, blocked)).predicted;
    await write.create(pair(plan, urgent)).predicted;

    // read each task's labels and each label's tasks through the junction
    const tasks = await client.task.findMany({
        with: { labels: { orderBy: { name: "asc" } } },
        orderBy: { title: "asc" },
    });
    const labels = await client.label.findMany({
        with: { tasks: { orderBy: { title: "asc" } } },
        orderBy: { name: "asc" },
    });

    expect({
        tasks: tasks.map((row) => [row.title, row.labels.map((each) => each.name)]),
        labels: labels.map((row) => [row.name, row.tasks.map((each) => each.title)]),
    }).toEqual({
        tasks: [
            ["Plan", ["urgent"]],
            ["Ship", ["blocked", "urgent"]],
        ],
        labels: [
            ["blocked", ["Ship"]],
            ["urgent", ["Plan", "Ship"]],
        ],
    });
});

test("relate the platform's types and an attaching type", () => {
    // relate the platform's types and notes with approvals and grant requests
    const graph = new RelationGraph([...Object.values(objectPackage.objects), note]);

    // describe each type's relations
    const described = Object.fromEntries(
        graph.objects
            .filter((type) => type.listing !== undefined)
            .map((type) => [
                type.table[TABLE].sqlName,
                Object.fromEntries(
                    Object.entries(graph.relations.of(type.table)).map(([name, relation]) => [
                        name,
                        [
                            relation.cardinality,
                            relation.table[TABLE].sqlName,
                            JSON.stringify(relation.on),
                            JSON.stringify(relation.where ?? null),
                        ].join(" "),
                    ]),
                ),
            ]),
    );
    expect(described).toMatchInlineSnapshot(`
      {
        "destack__access__grant": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"grant"}}]}",
        },
        "destack__access__invitation": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"invitation"}}]}",
        },
        "destack__access__relationship": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"relationship"}}]}",
        },
        "destack__access__role": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"role"}}]}",
        },
        "destack__object__activity": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"activity"}}]}",
        },
        "destack__object__approval": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"approval"}}]}",
          "parent:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"parentId"} null",
        },
        "destack__object__branch": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch"}}]}",
          "branchChanges": "many destack__object__branch_change {"kind":"key","column":"parentId","parent":"id"} null",
          "branchEntries": "many destack__object__branch_entry {"kind":"key","column":"parentId","parent":"id"} null",
          "grant-requests": "many destack__object__grant_request {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"branch"}}",
        },
        "destack__object__branch_change": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch-change"}}]}",
          "parent": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
        },
        "destack__object__branch_entry": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch-entry"}}]}",
          "parent": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
        },
        "destack__object__call": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"call"}}]}",
        },
        "destack__object__draft": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"draft"}}]}",
        },
        "destack__object__grant_request": {
          "approvals": "many destack__object__approval {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"grant-request"}}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"grant-request"}}]}",
          "parent:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"parentId"} null",
        },
        "destack__object__link": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"link"}}]}",
          "target:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__activity": "one destack__object__activity {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__object_view": "one destack__object__object_view {"kind":"key","column":"id","parent":"targetId"} {"deletedAt":{"isNull":true}}",
          "target:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__term": "one destack__object__term {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__text_run": "one destack__object__text_run {"kind":"key","column":"id","parent":"targetId"} null",
          "target:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"targetId"} null",
        },
        "destack__object__object_view": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"object-view"}}]}",
        },
        "destack__object__proof": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"proof"}}]}",
        },
        "destack__object__property": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"property"}}]}",
        },
        "destack__object__tag": {
          "ancestors": "many destack__object__tag {"kind":"ancestors","column":"parentId"} null",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"tag"}}]}",
          "descendants": "many destack__object__tag {"kind":"descendants","column":"parentId"} null",
          "taggings": "many destack__object__tagging {"kind":"key","column":"tagId","parent":"id"} null",
        },
        "destack__object__tagging": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"tagging"}}]}",
          "tag": "one destack__object__tag {"kind":"key","column":"id","parent":"tagId"} null",
        },
        "destack__object__template": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"template"}}]}",
          "root:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__activity": "one destack__object__activity {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__object_view": "one destack__object__object_view {"kind":"key","column":"id","parent":"rootId"} {"deletedAt":{"isNull":true}}",
          "root:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__term": "one destack__object__term {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__text_run": "one destack__object__text_run {"kind":"key","column":"id","parent":"rootId"} null",
          "root:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"rootId"} null",
        },
        "destack__object__term": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"term"}}]}",
          "textChunks": "many destack__object__text_chunk {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"term"}}",
        },
        "destack__object__text_chunk": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"text-chunk"}}]}",
          "parent:destack__object__term": "one destack__object__term {"kind":"key","column":"id","parent":"parentId"} null",
        },
        "destack__object__text_node": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"text-node"}}]}",
        },
        "destack__object__text_run": {
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"text-run"}}]}",
        },
        "example__notes__note": {
          "approvals": "many destack__object__approval {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1","type":"note"}}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"target":{"type":"note"}}]}",
          "grant-requests": "many destack__object__grant_request {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1","type":"note"}}",
        },
      }
    `);
});

test("follow junction labels live", async () => {
    // follow a task's labels before it has any
    const client = await openClient();
    const ship = await client.task.create({ title: "Ship" }).predicted;
    const urgent = await client.label.create({ name: "urgent" }).predicted;
    const live = client.task.findMany({ with: { labels: true } }).subscribe();
    const stopping = new AbortController();
    onTestFinished(async () => {
        stopping.abort();
        await live.close();
    });
    const values = live.watch(stopping.signal);
    const names = async () => {
        const next = await values.next();

        return next.done === true
            ? []
            : next.value.value.map((row) => row.labels.map((each) => each.name));
    };

    // read the task bare, then labelled through a new junction row, then with the label renamed
    const bare = await names();
    await client.taskLabel.create({
        task: task.reference(ship.scope, ship.id),
        label: label.reference(urgent.scope, urgent.id),
    }).predicted;
    const labelled = await names();
    await client.label.update({ id: urgent.id, name: "now" }).predicted;
    const renamed = await names();

    expect([bare, labelled, renamed]).toEqual([[[]], [["urgent"]], [["now"]]]);
});

test("refuse invalid junctions", () => {
    expect(() =>
        defineObject({
            name: "task-owner",
            plural: "taskOwners",
            title: t`${plural(argument("count"), { one: "Task owner", other: "Task owners" })}`,
            scope: device,
            storage: "local",
            isJunction: true,
            fields: { task: field.reference(task) },
            access,
        }),
    ).toThrow(
        new TypeError(
            "object 'task-owner' is a junction, so it references exactly two types, not 1",
        ),
    );
});

/** Store a device's tasks, labels and their junction in memory, as the device. */
async function openClient() {
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const id = Identifier.create("device", environment);
    const caller = principal.device.reference(Scope.universe.id, id);
    await DeviceReplica.migrate(database, caller.id, { task, label, taskLabel });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { task, label, taskLabel },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's own objects call no server")),
    });
    onTestFinished(() => client.$close());

    return client;
}
