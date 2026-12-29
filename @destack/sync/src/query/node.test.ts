import { expect, refusal, test } from "@destack/test";
import { Expression, type Table } from "@destack/db";
import { Node } from "./node.ts";
import type { Query } from "./query.ts";
import { comment, project, relations, tag, task, taskTag } from "../test/fixture.ts";

/** List the permissions guarding a task's points and title (read) and rank (manage). */
function guards(table: Table, columns: readonly string[]): readonly string[] {
    const guarded: Readonly<Record<string, string>> =
        table === task ? { points: "read", title: "read", rank: "manage" } : {};

    return [...new Set(columns.flatMap((column) => guarded[column] ?? []))];
}

test("read each node under the guard of its columns", () => {
    // include a project's tasks by title and roll up their points
    const root = new Node(
        "projects",
        {
            table: project,
            scopes: ["inbox"],
            relations,
            extras: { effort: Expression.rollup("sum", "tasks", { column: "points" }) },
            with: { tasks: { where: { title: "write" } } },
        },
        ["inbox"],
        guards,
    );

    // read the project unguarded, the included tasks and the rollup under read
    const permissions = root
        .nodes()
        .map((node) => [node.table === task ? "task" : "project", node.kind, node.permission]);
    expect(permissions).toEqual([
        ["project", "include", undefined],
        ["task", "include", "read"],
        ["task", "relation", "read"],
    ]);
});

test("refuse a node reading columns of different guards", async () => {
    // refuse tasks read by title under read and by rank under manage
    expect(await refusal(resolveRanked)).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "query 'projects.tasks' is invalid: reads columns guarded by 'read', 'manage'",
    ]);
});

test("refuse a limit by a column other than an enum", async () => {
    // refuse the first task of each project, as projects have no end
    const query = { table: task, scopes: ["inbox"], limit: 1, limitBy: ["projectId"] };
    expect(await refusal(() => new Node("tasks", query, ["inbox"]))).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "query 'tasks' is invalid: limits by 'projectId', which is not an enum",
    ]);
});

test("list the tables of a query's nodes", () => {
    // include tasks through a join, filtered and measured by relations at two levels
    const query: Query = {
        table: project,
        scopes: ["inbox"],
        relations,
        where: { stats: { tags: { scope: "inbox" } } },
        extras: { effort: Expression.rollup("sum", "tasks", { column: "points" }) },
        with: { tasks: { where: { comments: {} }, with: { tags: true } }, tags: true },
    };

    // list each table its resolved nodes read once
    const tables = [project, task, tag, taskTag, comment];
    const resolved = new Set(
        new Node("projects", query, ["inbox"]).nodes().map((each) => each.table),
    );
    expect([new Set(Node.tables(query)), resolved]).toEqual([new Set(tables), new Set(tables)]);
    expect(Node.tables(query)).toHaveLength(tables.length);
});

/** Resolve projects including their tasks by title, ordered by rank. */
function resolveRanked(): Node {
    return new Node(
        "projects",
        {
            table: project,
            scopes: ["inbox"],
            relations,
            with: { tasks: { where: { title: "write" }, orderBy: { rank: "asc" } } },
        },
        ["inbox"],
        guards,
    );
}
