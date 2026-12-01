import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { text } from "./column.ts";
import { Composite } from "./composite.ts";
import { defineTable, TABLE } from "./table.ts";

/** An object's package, type, scope and identifier. */
const reference = schema.object({
    packageId: schema.string().min(1),
    type: schema.string().min(1),
    scope: schema.string().min(1),
    id: schema.string().min(1),
});

/** A reference to an object of any type, its four columns in another order than its schema. */
const target = new Composite({
    schema: reference,
    parts: {
        packageId: "targetPackageId",
        type: "targetType",
        id: "targetId",
        scope: "targetScope",
    },
    key: "id",
});

/** A reference to a list, its package and type fixed, over its scope and identifier. */
const list = new Composite({
    schema: reference,
    parts: { scope: "listScope", id: "listId" },
    constants: () => ({ packageId: "package-1", type: "list" }),
    key: "id",
});

/** Links from a row to any object, on a list. */
const links = defineTable(
    "composite_link",
    {
        id: text("id").primaryKey(),
        targetPackageId: text("target_package_id"),
        targetType: text("target_type"),
        targetScope: text("target_scope"),
        targetId: text("target_id"),
        listScope: text("list_scope"),
        listId: text("list_id"),
    },
    { composites: { target, list } },
)[TABLE];

/** A task in space 1, the reference every link here points at. */
const task = { packageId: "package-2", type: "task", scope: "space-1", id: "task-1" };

test("read a row's composite columns as one value each, none where its key is absent", () => {
    const row = {
        id: "link-1",
        targetPackageId: "package-2",
        targetType: "task",
        targetScope: "space-1",
        targetId: "task-1",
        listScope: null,
        listId: null,
    };

    expect(links.record(row)).toEqual({ id: "link-1", target: task, list: null });

    // read each value in its schema's order, as a parse orders it, whatever order it is stored in
    expect(Object.keys(target.read(row) ?? {})).toEqual(Object.keys(reference.shape));
});

test("write a record's composite values into their columns, none as nulls", () => {
    const listed = { packageId: "package-1", type: "list", scope: "space-1", id: "list-1" };

    expect([
        links.row({ id: "link-1", target: task, list: listed }),
        links.row({ id: "link-2", list: null }),
    ]).toEqual([
        {
            id: "link-1",
            targetPackageId: "package-2",
            targetType: "task",
            targetScope: "space-1",
            targetId: "task-1",
            listScope: "space-1",
            listId: "list-1",
        },
        { id: "link-2", listScope: null, listId: null },
    ]);
});

test("refuse a value that changes a constant part or misses its schema", () => {
    const page = { packageId: "package-1", type: "page", scope: "space-1", id: "page-1" };
    expect([
        refused(() => links.row({ list: page })),
        refused(() => links.condition({ list: { type: "page" } })),
        refused(() => links.row({ target: { ...task, scope: "" } })),
    ]).toEqual([
        "TypeError: value of 'list' is invalid: its 'type' must be 'list', not 'page'",
        "TypeError: value of 'list' is invalid: its 'type' must be 'list', not 'page'",
        String(reference.safeParse({ ...task, scope: "" }).error),
    ]);
});

test("write conditions on values on their columns, and leave conditions on related objects", () => {
    const other = { ...task, id: "task-2" };

    expect([
        links.condition({ target: task }),
        links.condition({ target: { type: "task" }, id: "link-1" }),
        links.condition({ list: { isNull: true } }),
        links.condition({ target: { in: [task, other] } }),
        links.condition({ OR: [{ target: { id: "task-1" } }, { list: { isNotNull: true } }] }),
        links.condition({ target: { id: { in: ["task-1", "task-2"] } } }),
        links.condition({ target: { title: "Ship" }, list: true }),
    ]).toEqual([
        {
            AND: [
                {
                    targetPackageId: "package-2",
                    targetType: "task",
                    targetScope: "space-1",
                    targetId: "task-1",
                },
            ],
        },
        { id: "link-1", AND: [{ targetType: "task" }] },
        { AND: [{ listId: { isNull: true } }] },
        {
            AND: [
                {
                    OR: [
                        {
                            targetPackageId: "package-2",
                            targetType: "task",
                            targetScope: "space-1",
                            targetId: "task-1",
                        },
                        {
                            targetPackageId: "package-2",
                            targetType: "task",
                            targetScope: "space-1",
                            targetId: "task-2",
                        },
                    ],
                },
            ],
        },
        {
            OR: [{ AND: [{ targetId: "task-1" }] }, { AND: [{ listId: { isNotNull: true } }] }],
        },
        { AND: [{ targetId: { in: ["task-1", "task-2"] } }] },
        { target: { title: "Ship" }, list: true },
    ]);
});

test("share a part with the row, refusing another, and refuse a composite's column by name", () => {
    // store a parent in its row's own scope
    const parent = new Composite({
        schema: reference,
        parts: { packageId: "parentPackageId", type: "parentType", id: "parentId" },
        shared: { scope: "scope" },
        key: "id",
    });
    const nested = defineTable(
        "composite_nested",
        {
            id: text("id").primaryKey(),
            scope: text("scope").notNull(),
            parentPackageId: text("parent_package_id"),
            parentType: text("parent_type"),
            parentId: text("parent_id"),
        },
        { composites: { parent } },
    )[TABLE];
    const row = { id: "note-1", scope: "space-1", ...nested.row({ parent: task }) };

    expect({
        read: nested.record({ ...row, scope: "space-1" }),
        written: nested.row({ id: "note-1", scope: "space-1", parent: task }),
        elsewhere: refused(() => nested.row({ scope: "space-2", parent: task })),
        column: refused(() => nested.row({ parentId: "task-1" })),
        condition: refused(() => nested.condition({ parentId: "task-1" })),
        scoped: nested.condition({ scope: "space-1", parent: { id: "task-1" } }),
        compared: [nested.compare("parentId", "task-1"), nested.compare("scope", "space-1")],
    }).toEqual({
        read: { id: "note-1", scope: "space-1", parent: task },
        written: {
            id: "note-1",
            scope: "space-1",
            parentPackageId: "package-2",
            parentType: "task",
            parentId: "task-1",
        },
        elsewhere:
            "TypeError: value of 'parent' is invalid: its 'scope' must be the row's \"space-2\"",
        column: "TypeError: 'parentId' is invalid: it is a column of 'parent', use 'parent' instead",
        condition:
            "TypeError: 'parentId' is invalid: it is a column of 'parent', use 'parent' instead",
        scoped: { scope: "space-1", AND: [{ parentId: "task-1" }] },
        compared: [{ parent: { id: "task-1" } }, { scope: "space-1" }],
    });
});

test("compare a part with another composite's part by its path, refusing a stored column", () => {
    // compare the target with the list in its own scope, nested in combined conditions
    const compared = links.condition({
        OR: [{ target: { id: { ne: { field: "list.id" } } } }, { id: { eq: { field: "id" } } }],
    });

    expect({
        compared,
        stored: refused(() => links.condition({ id: { ne: { field: "listId" } } })),
        unknown: refused(() => links.condition({ id: { ne: { field: "list.type" } } })),
    }).toEqual({
        compared: {
            OR: [
                { AND: [{ targetId: { ne: { field: "listId" } } }] },
                { id: { eq: { field: "id" } } },
            ],
        },
        stored: "TypeError: 'listId' is invalid: it is a column of 'list', use 'list' instead",
        unknown: "TypeError: field 'list.type' is invalid: 'list' has no part 'type'",
    });
});

/** Report what an act threw, or that it was accepted. */
function refused(act: () => unknown): string {
    try {
        act();

        return "accepted";
    } catch (error) {
        return String(error);
    }
}

test("take a written value without a part a call completes, and still require the others", () => {
    // complete a target's scope from the object it refers to
    const completed = new Composite({
        schema: reference,
        parts: { scope: "placeScope", id: "placeId" },
        constants: () => ({ packageId: "package-1", type: "place" }),
        completed: ["scope"],
        key: "id",
    });

    // take a value by its identifier alone, and refuse one without it
    expect([
        completed.input.safeParse({ id: "place-1" }).success,
        completed.input.safeParse({ scope: "space-1" }).success,
    ]).toEqual([true, false]);
});

test("refuse a written row storing a value's key without a part every value has", () => {
    // store a whole target, and one without its scope
    const whole = {
        targetPackageId: "package-2",
        targetType: "task",
        targetScope: "space-1",
        targetId: "task-1",
    };
    const missing = { ...whole, targetScope: null };

    // take a whole value and no value, and refuse the one without its scope
    links.requireStored(whole);
    links.requireStored({ targetId: null });
    expect(() => links.requireStored(missing)).toThrow(
        new TypeError("value of 'target' is invalid: its column 'targetScope' is missing"),
    );
});
