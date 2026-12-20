import { expect, onTestFinished, test } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { boolean, integer, text } from "../table/column.ts";
import { defineTable } from "../table/table.ts";
import { defineDatabase } from "../declare/database.ts";
import { defineRelations } from "./relation.ts";
import { FindOptions } from "./model.ts";
import { Expression } from "../expression/expression.ts";
import { testSimulation } from "@destack/test/world";

/** Projects with tasks. */
const project = defineTable("project", {
    /** The project identity. */
    id: text("id").primaryKey(),
    /** The project name. */
    name: text("name").notNull(),
});

/** Tasks of a project, with a rank and a lead. */
const task = defineTable("task", {
    /** The task identity. */
    id: text("id").primaryKey(),
    /** The task's project. */
    projectId: text("project_id"),
    /** The task title. */
    title: text("title").notNull(),
    /** The task's place in its project. */
    rank: integer("rank").notNull(),
    /** Whether the task is done. */
    isDone: boolean("is_done").notNull(),
});

/** Labels for tasks. */
const tag = defineTable("tag", {
    /** The tag identity. */
    id: text("id").primaryKey(),
    /** The label. */
    label: text("label").notNull(),
});

/** The tags of each task. */
const taskTag = defineTable("task_tag", {
    /** The tagged task. */
    taskId: text("task_id").primaryKey(),
    /** The tag. */
    tagId: text("tag_id").primaryKey(),
});

/** Pages nested in one forest per space. */
const page = defineTable(
    "page",
    {
        /** The page identity. */
        id: text("id").primaryKey(),
        /** The page's space. */
        space: text("space").notNull(),
        /** The page above, absent for a root. */
        parentId: text("parent_id"),
    },
    { tree: { id: "id", scope: "space", parent: "parentId" } },
);

/** The relations between the tables. */
const relations = defineRelations({ project, task, tag, taskTag, page }, (relate) => ({
    project: {
        tasks: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
        open: relate.many.task({
            from: relate.project.id,
            to: relate.task.projectId,
            where: { isDone: false },
        }),
    },
    task: {
        project: relate.one.project({ from: relate.task.projectId, to: relate.project.id }),
        tags: relate.many.tag({
            from: relate.task.id.through(relate.taskTag.taskId),
            to: relate.tag.id.through(relate.taskTag.tagId),
        }),
    },
}));

/** The database with the tables and their relations. */
const database = defineDatabase({
    name: "work",
    tables: [project, task, tag, taskTag, page],
    relations,
});

/** Open the database with two projects, five tasks, two tags and a page forest. */
async function open() {
    const opened = await TestDatabase.create(database, {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const connection = opened.database;
    await connection.insert(project).values([
        { id: "p1", name: "Garden" },
        { id: "p2", name: "House" },
    ]);
    await connection.insert(task).values([
        { id: "t1", projectId: "p1", title: "Dig", rank: 2, isDone: true },
        { id: "t2", projectId: "p1", title: "Plant", rank: 1, isDone: false },
        { id: "t3", projectId: "p1", title: "Water", rank: 3, isDone: false },
        { id: "t4", projectId: "p2", title: "Paint", rank: 1, isDone: true },
        { id: "t5", projectId: null, title: "Rest", rank: 1, isDone: false },
    ]);
    await connection.insert(tag).values([
        { id: "g1", label: "outdoor" },
        { id: "g2", label: "slow" },
    ]);
    await connection.insert(taskTag).values([
        { taskId: "t1", tagId: "g1" },
        { taskId: "t1", tagId: "g2" },
        { taskId: "t2", tagId: "g1" },
    ]);
    await connection.transaction((transaction) =>
        transaction
            .insert(page)
            .values([
                { id: "a", space: "s", parentId: null },
                { id: "b", space: "s", parentId: "a" },
                { id: "c", space: "s", parentId: "b" },
            ])
            .execute(),
    );

    return connection;
}

test("include ranked and joined rows", async () => {
    const connection = await open();

    // limit each project's tasks separately, in rank order
    expect(
        await connection.query.project.findMany({
            columns: { name: true },
            orderBy: { name: "asc" },
            with: { tasks: { columns: { title: true }, orderBy: { rank: "asc" }, limit: 2 } },
        }),
    ).toEqual([
        { name: "Garden", tasks: [{ title: "Plant" }, { title: "Dig" }] },
        { name: "House", tasks: [{ title: "Paint" }] },
    ]);

    // read a task without a project as null, and tags through the join table
    expect(
        await connection.query.task.findMany({
            columns: { title: true },
            where: { rank: 1 },
            orderBy: { title: "asc" },
            with: { project: { columns: { name: true } }, tags: { columns: { label: true } } },
        }),
    ).toEqual([
        { title: "Paint", project: { name: "House" }, tags: [] },
        { title: "Plant", project: { name: "Garden" }, tags: [{ label: "outdoor" }] },
        { title: "Rest", project: null, tags: [] },
    ]);
});

test("select through relations", async () => {
    const connection = await open();

    // select the projects with an open task, counting their open tasks
    expect(
        await connection.query.project.findMany({
            columns: { name: true },
            where: { open: true },
            extras: { pending: { kind: "rollup", function: "count", via: "open", where: {} } },
        }),
    ).toEqual([{ name: "Garden", pending: 2 }]);

    // select the tagged tasks, reading each task's project name
    expect(
        await connection.query.task.findMany({
            columns: { title: true },
            where: { tags: { label: "outdoor" } },
            orderBy: { title: "asc" },
            extras: { projectName: { kind: "lookup", via: "project", column: "name" } },
        }),
    ).toEqual([
        { title: "Dig", projectName: "Garden" },
        { title: "Plant", projectName: "Garden" },
    ]);
});

test("take the first and last related row's value", async () => {
    const connection = await open();

    // take each project's first and last task by an order
    const ends = (by: string) =>
        connection.query.project.findMany({
            columns: { name: true },
            orderBy: { name: "asc" },
            extras: {
                first: Expression.rollup("first", "tasks", { column: "title", by }),
                last: Expression.rollup("last", "tasks", { column: "title", by }),
            },
        });
    expect(await ends("rank")).toEqual([
        { name: "Garden", first: "Plant", last: "Water" },
        { name: "House", first: "Paint", last: "Paint" },
    ]);

    // break ties by the key
    expect(await ends("isDone")).toEqual([
        { name: "Garden", first: "Plant", last: "Dig" },
        { name: "House", first: "Paint", last: "Paint" },
    ]);
    expect(await ends("projectId")).toEqual([
        { name: "Garden", first: "Dig", last: "Water" },
        { name: "House", first: "Paint", last: "Paint" },
    ]);

    // refuse an unknown order column
    await expect(
        (async () =>
            await connection.query.project.findMany({
                columns: { name: true },
                extras: {
                    first: Expression.rollup("first", "tasks", { column: "title", by: "size" }),
                },
            }))(),
    ).rejects.toThrow(
        "rollup 'first' of 'tasks' is invalid: orders by unknown column 'size' of 'task'",
    );
});

test("include tree descendants", async () => {
    const connection = await open();

    // read every node below and above each node
    const pages = await connection.query.page.findMany({
        columns: { id: true },
        orderBy: { id: "asc" },
        with: {
            descendants: { columns: { id: true }, orderBy: { id: "asc" } },
            ancestors: { columns: { id: true }, orderBy: { id: "asc" } },
        },
    });
    expect(pages).toEqual([
        { id: "a", descendants: [{ id: "b" }, { id: "c" }], ancestors: [] },
        { id: "b", descendants: [{ id: "c" }], ancestors: [{ id: "a" }] },
        { id: "c", descendants: [], ancestors: [{ id: "a" }, { id: "b" }] },
    ]);
});

test("read the first row", async () => {
    const connection = await open();

    // read the first and a missing row
    expect([
        await connection.query.task.findFirst({ columns: { id: true }, orderBy: { rank: "desc" } }),
        await connection.query.task.findFirst({ where: { title: "Sweep" } }),
    ]).toEqual([{ id: "t3" }, undefined]);
});

test("contain reads within an unlimited read they imply", () => {
    // a followed read of open tasks with their projects
    const followed: FindOptions = { where: { isDone: false }, with: { project: true } };

    // expect narrower reads contained, and limited, wider or extra reads refused
    const reads: FindOptions[] = [
        { where: { AND: [{ isDone: false }, { title: "Sweep" }] } },
        { where: { isDone: false }, with: { project: { where: { name: "Home" } } } },
        { where: { isDone: false }, with: { owner: true } },
        { where: { title: "Sweep" } },
        { where: { isDone: false }, extras: { rank: { kind: "column", name: "rank" } } },
    ];
    expect(reads.map((read) => FindOptions.contains(followed, read))).toEqual([
        true,
        true,
        false,
        false,
        false,
    ]);
    expect(FindOptions.contains({ ...followed, limit: 10 }, { where: { isDone: false } })).toBe(
        false,
    );
});
