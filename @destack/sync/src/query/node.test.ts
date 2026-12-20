import { expect, refusal, test } from "@destack/test";
import { Expression, type Table } from "@destack/db";
import { Node } from "./node.ts";
import { project, relations, task } from "../test/fixture.ts";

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
