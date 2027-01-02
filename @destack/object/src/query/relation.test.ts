import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { argument, plural, t } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ObjectRemote, Subscription } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject, ObjectType } from "../object/index.ts";
import { device } from "../object/device.ts";
import { Layout } from "../presentation/layout.ts";
import { term } from "../test/term.ts";
import { nested, presentable, shareable } from "../trait/index.ts";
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
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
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
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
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
        title: t`${plural(argument("count"), { one: "task label", other: "task labels" })}`,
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

test("serve each type with its extensions and their text types", () => {
    // define pages that can be terms
    const page = defineObject({
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        attachments: [term.extend({ by: "write" })],
        traits: [shareable({})],
    });

    // relate pages alone
    const graph = new RelationGraph([page]);

    expect(graph.objects.map((type) => type.name)).toEqual([
        "page",
        "term",
        "text-chunk",
        "text-node",
    ]);
});

test("read the types that the layouts of a type follow", () => {
    // list the pages with a comment
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            scope: device,
            storage: "local",
            fields: { title: field.string() },
            access,
            traits: [
                presentable({
                    title: "title",
                    layouts: [
                        Layout.of({
                            name: "discussed",
                            title: t`Discussed`,
                            display: { kind: "list" },
                            where: { comments: { text: { isNull: false } } },
                        }),
                    ],
                }),
            ],
        },
        (method) => ({ create: method.create() }),
    );
    const comment = defineObject(
        {
            name: "comment",
            plural: "comments",
            title: t`${plural(argument("count"), { one: "comment", other: "comments" })}`,
            scope: device,
            storage: "local",
            fields: { text: field.string().optional() },
            access: { permissions: { read: through("parent", "read") } },
            traits: [nested({ in: page, delete: "cascade", add: "write" })],
        },
        (method) => ({ create: method.create({ permission: "read" }) }),
    );

    // expect the comments beside the pages, and the pages alone without them
    const read = (known: readonly ObjectType[]) =>
        new RelationGraph(known).withRead([page]).map(({ name }) => name);
    expect({ both: read([page, comment]), alone: read([page]) }).toEqual({
        both: ["page", "comment"],
        alone: ["page"],
    });
});

test("refuse an attachment type listed twice", () => {
    // declare notices of tracked objects
    const notice = defineObject(
        {
            name: "notice",
            plural: "notices",
            title: t`${plural(argument("count"), { one: "notice", other: "notices" })}`,
            fields: {},
            access: { permissions: { read: through("parent", "read") } },
            on: [{ object: term, by: "read" }],
            traits: [nested({ in: "any", add: "notify" })],
        },
        (method) => ({ list: method.list() }),
    );

    // attach it once, and refuse a list repeating it
    const [host] = ObjectType.compose([term, notice]);
    expect(host?.attachments.map((each) => each.object.name)).toEqual(["notice"]);
    expect(() => ObjectType.compose([term, notice, notice])).toThrow(
        new TypeError("cannot attach 'notice': it is listed twice"),
    );

    // list each type once, the first of its copies
    const copy = notice.with({});
    expect(ObjectType.distinct([term, notice, term, copy])).toEqual([term, notice]);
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
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"grant"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"grant"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"grant"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"grant"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"grant"}}]}",
        },
        "destack__access__invitation": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"invitation"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"invitation"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"invitation"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"invitation"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"invitation"}}]}",
        },
        "destack__access__relationship": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"relationship"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"relationship"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"relationship"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"relationship"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"relationship"}}]}",
        },
        "destack__access__role": {
          "access-requests": "many destack__object__access_request {"kind":"key","column":"roleId","parent":"id"} null",
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"role"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role"}}]}",
        },
        "destack__access__role_permission": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role-permission"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"target":{"type":"role-permission"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role-permission"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role-permission"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0c80b-614e-739e-a21a-66fd749e17ca"}},{"object":{"type":"role-permission"}}]}",
        },
        "destack__object__access_request": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"access-request"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"access-request"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"access-request"}}]}",
          "object:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"objectId"} null",
          "object:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"objectId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"access-request"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"access-request"}}]}",
          "role": "one destack__access__role {"kind":"key","column":"id","parent":"roleId"} null",
        },
        "destack__object__approval": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"approval"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"approval"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"approval"}}]}",
          "parent:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"parentId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"approval"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"approval"}}]}",
        },
        "destack__object__availability": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"availability"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"availability"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"availability"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"availability"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"availability"}}]}",
        },
        "destack__object__branch": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch"}}]}",
          "branchChanges": "many destack__object__branch_change {"kind":"key","column":"parentId","parent":"id"} null",
          "branchEntries": "many destack__object__branch_entry {"kind":"key","column":"parentId","parent":"id"} null",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch"}}]}",
          "grant-requests": "many destack__object__grant_request {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"branch"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch"}}]}",
        },
        "destack__object__branch_change": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-change"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch-change"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-change"}}]}",
          "parent": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-change"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-change"}}]}",
        },
        "destack__object__branch_entry": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-entry"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"branch-entry"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-entry"}}]}",
          "parent": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-entry"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"branch-entry"}}]}",
        },
        "destack__object__call": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"call"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"call"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"call"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"call"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"call"}}]}",
        },
        "destack__object__comment": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"comment"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"comment"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"comment"}}]}",
          "parent:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "reactions": "many destack__object__reaction {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"comment"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"comment"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"comment"}}]}",
          "revisions": "many destack__object__revision {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"comment"}}",
          "textChunks": "many destack__object__text_chunk {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"comment"}}",
          "thread": "one destack__object__comment {"kind":"key","column":"id","parent":"threadId"} null",
        },
        "destack__object__cover": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"cover"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"cover"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"cover"}}]}",
          "parent:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"cover"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"cover"}}]}",
        },
        "destack__object__draft": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"draft"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"draft"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"draft"}}]}",
          "object:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"objectId"} null",
          "object:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"objectId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"draft"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"draft"}}]}",
        },
        "destack__object__favorite": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"favorite"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"favorite"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"favorite"}}]}",
          "object:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"objectId"} null",
          "object:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"objectId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"favorite"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"favorite"}}]}",
        },
        "destack__object__file": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"file"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"file"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"file"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"file"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"file"}}]}",
          "revisions": "many destack__object__revision {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"file"}}",
        },
        "destack__object__grant_request": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"grant-request"}}]}",
          "approvals": "many destack__object__approval {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"grant-request"}}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"grant-request"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"grant-request"}}]}",
          "parent:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"parentId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"grant-request"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"grant-request"}}]}",
        },
        "destack__object__layout": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"layout"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"layout"}}]}",
          "comments": "many destack__object__comment {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"layout"}}",
          "covers": "many destack__object__cover {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"layout"}}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"layout"}}]}",
          "reactions": "many destack__object__reaction {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"layout"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"layout"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"layout"}}]}",
          "revisions": "many destack__object__revision {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"layout"}}",
        },
        "destack__object__link": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"link"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"link"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"link"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"link"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"link"}}]}",
          "target:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"targetId"} {"deletedAt":{"isNull":true}}",
          "target:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"targetId"} {"deletedAt":{"isNull":true}}",
          "target:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"targetId"} {"deletedAt":{"isNull":true}}",
          "target:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"targetId"} null",
          "target:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"targetId"} null",
          "target:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"targetId"} null",
        },
        "destack__object__presence": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"presence"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"presence"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"presence"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"presence"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"presence"}}]}",
        },
        "destack__object__proof": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"proof"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"proof"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"proof"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"proof"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"proof"}}]}",
        },
        "destack__object__property": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"property"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"property"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"property"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"property"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"property"}}]}",
        },
        "destack__object__reaction": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"reaction"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"reaction"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"reaction"}}]}",
          "parent:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"reaction"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"reaction"}}]}",
        },
        "destack__object__receipt": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"receipt"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"receipt"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"receipt"}}]}",
          "object:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"objectId"} null",
          "object:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"objectId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"receipt"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"receipt"}}]}",
        },
        "destack__object__review": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"review"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"review"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"review"}}]}",
          "object:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"objectId"} {"deletedAt":{"isNull":true}}",
          "object:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"objectId"} null",
          "object:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"objectId"} null",
          "object:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"objectId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"review"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"review"}}]}",
        },
        "destack__object__revision": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"revision"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"revision"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"revision"}}]}",
          "parent:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"parentId"} null",
          "parent:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "parent:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"parentId"} {"deletedAt":{"isNull":true}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"revision"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"revision"}}]}",
        },
        "destack__object__screen": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"screen"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"screen"}}]}",
          "comments": "many destack__object__comment {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"screen"}}",
          "covers": "many destack__object__cover {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"screen"}}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"screen"}}]}",
          "reactions": "many destack__object__reaction {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"screen"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"screen"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"screen"}}]}",
          "revisions": "many destack__object__revision {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"screen"}}",
        },
        "destack__object__tag": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tag"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"tag"}}]}",
          "comments": "many destack__object__comment {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"tag"}}",
          "covers": "many destack__object__cover {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"tag"}}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tag"}}]}",
          "reactions": "many destack__object__reaction {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"tag"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tag"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tag"}}]}",
          "revisions": "many destack__object__revision {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141","type":"tag"}}",
          "taggings": "many destack__object__tagging {"kind":"key","column":"tagId","parent":"id"} null",
        },
        "destack__object__tagging": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tagging"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"tagging"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tagging"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tagging"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"tagging"}}]}",
          "tag": "one destack__object__tag {"kind":"key","column":"id","parent":"tagId"} {"deletedAt":{"isNull":true}}",
        },
        "destack__object__template": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"template"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"template"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"template"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"template"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"template"}}]}",
          "root:destack__access__grant": "one destack__access__grant {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__invitation": "one destack__access__invitation {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__relationship": "one destack__access__relationship {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__role": "one destack__access__role {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__access__role_permission": "one destack__access__role_permission {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__access_request": "one destack__object__access_request {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__approval": "one destack__object__approval {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__availability": "one destack__object__availability {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch": "one destack__object__branch {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch_change": "one destack__object__branch_change {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__branch_entry": "one destack__object__branch_entry {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__call": "one destack__object__call {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__cover": "one destack__object__cover {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__draft": "one destack__object__draft {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__favorite": "one destack__object__favorite {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__file": "one destack__object__file {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__grant_request": "one destack__object__grant_request {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__layout": "one destack__object__layout {"kind":"key","column":"id","parent":"rootId"} {"deletedAt":{"isNull":true}}",
          "root:destack__object__link": "one destack__object__link {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__presence": "one destack__object__presence {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__proof": "one destack__object__proof {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__property": "one destack__object__property {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__reaction": "one destack__object__reaction {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__receipt": "one destack__object__receipt {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__review": "one destack__object__review {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__revision": "one destack__object__revision {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__screen": "one destack__object__screen {"kind":"key","column":"id","parent":"rootId"} {"deletedAt":{"isNull":true}}",
          "root:destack__object__tag": "one destack__object__tag {"kind":"key","column":"id","parent":"rootId"} {"deletedAt":{"isNull":true}}",
          "root:destack__object__tagging": "one destack__object__tagging {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__template": "one destack__object__template {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__text_chunk": "one destack__object__text_chunk {"kind":"key","column":"id","parent":"rootId"} null",
          "root:destack__object__text_node": "one destack__object__text_node {"kind":"key","column":"id","parent":"rootId"} null",
          "root:example__notes__note": "one example__notes__note {"kind":"key","column":"id","parent":"rootId"} null",
        },
        "destack__object__text_chunk": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-chunk"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"text-chunk"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-chunk"}}]}",
          "parent:destack__object__comment": "one destack__object__comment {"kind":"key","column":"id","parent":"parentId"} null",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-chunk"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-chunk"}}]}",
        },
        "destack__object__text_node": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-node"}}]}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"target":{"type":"text-node"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-node"}}]}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-node"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01a0d462-1b26-7401-be27-6258e0a32141"}},{"object":{"type":"text-node"}}]}",
        },
        "example__notes__note": {
          "accessRequests": "many destack__object__access_request {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"object":{"type":"note"}}]}",
          "approvals": "many destack__object__approval {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1","type":"note"}}",
          "backlinks": "many destack__object__link {"kind":"key","column":"targetId","parent":"id"} {"AND":[{"target":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"target":{"type":"note"}}]}",
          "favorites": "many destack__object__favorite {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"object":{"type":"note"}}]}",
          "grant-requests": "many destack__object__grant_request {"kind":"key","column":"parentId","parent":"id"} {"parent":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1","type":"note"}}",
          "receipts": "many destack__object__receipt {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"object":{"type":"note"}}]}",
          "reviews": "many destack__object__review {"kind":"key","column":"objectId","parent":"id"} {"AND":[{"object":{"packageId":"package-01996ab0-0000-7000-8000-0000000000f1"}},{"object":{"type":"note"}}]}",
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
    const values = Subscription.watch(live, stopping.signal);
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
            title: t`${plural(argument("count"), { one: "task owner", other: "task owners" })}`,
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
