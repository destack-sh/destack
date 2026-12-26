import { expect, test } from "@destack/test";
import { type Condition, Expression, sql, type Table, TABLE } from "@destack/db";
import { Node } from "./node.ts";
import type { Query } from "./query.ts";
import { Visibility } from "./visibility.ts";
import { project, relations } from "../test/fixture.ts";

test("read an audience's related rows in the scopes of the query", async () => {
    // roll up the tasks and the tags of an inbox's projects
    const root = new Node(
        "projects",
        {
            table: project,
            scopes: ["inbox"],
            relations,
            extras: {
                tasks: Expression.rollup("count", "tasks"),
                tags: Expression.rollup("count", "tags"),
            },
        },
        ["inbox"],
    );

    // record what the audience is asked for many projects, then for one
    const asked = async (id?: string) => {
        const reads: [string, Query["scopes"] | undefined, Condition | undefined][] = [];
        const readable = async (
            table: Table,
            _permission?: string,
            scopes?: Query["scopes"],
            where?: Condition,
        ) => {
            reads.push([table[TABLE].name, scopes, where]);

            return sql`true`;
        };
        await Visibility.of(root, { readable }, id);

        return reads.toSorted(([left], [right]) => left.localeCompare(right));
    };

    // expect the tasks of the inbox, and the tags of every project's own scope
    expect({ many: await asked(), one: await asked("home") }).toEqual({
        many: [
            ["tag", "every", {}],
            ["task", ["inbox"], {}],
        ],
        one: [
            ["tag", "every", { scope: "home" }],
            ["task", ["inbox"], { projectId: "home" }],
        ],
    });
});
