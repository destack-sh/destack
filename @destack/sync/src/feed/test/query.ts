import { type Table, Condition, type Extras, Expression } from "@destack/db";
import type { Query } from "../../query/query.ts";
import { comment, page, project, relations, tag, task, taskTag } from "../../test/fixture.ts";
import { ConditionAudience, type Guard } from "./audience.ts";

/** The scopes every query set follows. */
const ROUTES = ["inbox"];

/** Queries of every row: filters over each table. */
export const FILTERS: Readonly<Record<string, Query>> = {
    projects: { table: project, scopes: ROUTES, where: { name: { ne: "x" } } },
    open: {
        table: task,
        scopes: ROUTES,
        where: { state: "open", points: { isNotNull: true } },
    },
    comments: {
        table: comment,
        scopes: ROUTES,
        where: { OR: [{ position: { lt: 2 } }, { position: { gt: 4 } }] },
    },
};

/** Queries of ordered windows. */
export const WINDOWS: Readonly<Record<string, Query>> = {
    top: {
        table: task,
        scopes: ROUTES,
        where: { points: { gte: 2 } },
        orderBy: { rank: "desc" },
        limit: 4,
    },
    queue: {
        table: task,
        scopes: ROUTES,
        orderBy: { state: "asc", points: "desc", rank: "asc" },
        limit: 5,
    },
    perState: {
        table: task,
        scopes: ROUTES,
        orderBy: { rank: "asc" },
        limit: 2,
        limitBy: ["state"],
    },
};

/** Queries of a tree of projects, tasks and comments with tallies. */
export const TREE: Readonly<Record<string, Query>> = {
    projects: {
        table: project,
        scopes: ROUTES,
        relations,
        where: { name: { ne: "x" } },
        with: {
            tasks: {
                where: { state: { in: ["open", "doing"] } },
                orderBy: { rank: "desc" },
                limit: 2,
                with: {
                    comments: {
                        orderBy: { position: "asc" },
                        limit: 2,
                    },
                },
            },
            stats: {
                aggregate: {
                    groupBy: ["state"],
                    values: {
                        tasks: { function: "count" },
                        ranks: { function: "sum", column: "rank" },
                        top: { function: "max", column: "rank" },
                        low: { function: "min", column: "rank" },
                        mean: { function: "avg", column: "points" },
                    },
                },
            },
        },
    },
    done: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { state: "done" },
        with: { project: true },
    },
};

/** Queries of tallies over a root and per state. */
export const TALLIES: Readonly<Record<string, Query>> = {
    totals: {
        table: task,
        scopes: ROUTES,
        aggregate: {
            groupBy: ["state"],
            values: {
                tasks: { function: "count" },
                low: { function: "min", column: "rank" },
                high: { function: "max", column: "rank" },
                points: { function: "sum", column: "points" },
                mean: { function: "avg", column: "points" },
            },
        },
    },
    all: {
        table: comment,
        scopes: ROUTES,
        aggregate: { values: { comments: { function: "count" } } },
    },
};

/** Queries through junction and tree paths. */
export const PATHS: Readonly<Record<string, Query>> = {
    tagged: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { state: { ne: "done" } },
        with: {
            tags: { orderBy: { name: "asc" }, limit: 2 },
            count: { aggregate: { values: { tags: { function: "count" } } } },
        },
    },
    roots: {
        table: page,
        scopes: ROUTES,
        relations,
        where: { parentId: { isNull: true } },
        with: {
            below: {
                orderBy: { rank: "asc" },
                limit: 3,
            },
            size: {
                aggregate: {
                    groupBy: ["rank"],
                    values: { pages: { function: "count" } },
                },
            },
        },
    },
    branches: {
        table: page,
        scopes: ROUTES,
        relations,
        where: { rank: { ne: 3 } },
        orderBy: { rank: "asc" },
        limit: 2,
        limitBy: ["kind"],
        with: {
            above: { where: { rank: { ne: 3 } }, orderBy: { rank: "asc" } },
            below: { where: { rank: { ne: 3 } }, orderBy: { rank: "asc" } },
        },
    },
    crumbs: {
        table: page,
        scopes: ROUTES,
        relations,
        where: { rank: { gte: 6 } },
        with: { above: true },
    },
};

/** Queries of limited tree includes with member chains. */
export const CHAINS: Readonly<Record<string, Query>> = {
    roots: {
        table: page,
        scopes: ROUTES,
        relations,
        where: { parentId: { isNull: true } },
        with: {
            below: {
                where: { rank: { lt: 5 } },
                orderBy: { rank: "asc" },
                limit: 2,
            },
        },
    },
};

/** A task's formula values: a score, a ratio missing on zero, and a label. */
const FORMULAS: Extras = {
    score: Expression.multiply(
        Expression.column("rank"),
        Expression.coalesce(Expression.column("points"), Expression.literal(1)),
    ),
    ratio: Expression.divide(
        Expression.column("points"),
        Expression.subtract(Expression.column("rank"), Expression.literal(4)),
    ),
    label: Expression.coalesce(Expression.column("title"), Expression.literal("untitled")),
};

/** Queries over formula columns. */
export const COMPUTED: Readonly<Record<string, Query>> = {
    scored: {
        table: task,
        scopes: ROUTES,
        extras: FORMULAS,
        where: { score: { gt: 6 } },
        orderBy: { ratio: "desc", score: "asc" },
        limit: 4,
    },
    boards: {
        table: project,
        scopes: ROUTES,
        relations,
        with: {
            tasks: {
                extras: FORMULAS,
                orderBy: { score: "desc" },
                limit: 2,
            },
            scores: {
                extras: FORMULAS,
                aggregate: {
                    groupBy: ["ratio"],
                    values: {
                        tasks: { function: "count" },
                        total: { function: "sum", column: "score" },
                        best: { function: "max", column: "score" },
                        mean: { function: "avg", column: "ratio" },
                    },
                },
            },
        },
    },
    below: {
        table: page,
        scopes: ROUTES,
        relations,
        where: { parentId: { isNull: true } },
        with: {
            deep: {
                extras: {
                    weight: Expression.subtract(Expression.literal(10), Expression.column("rank")),
                },
                where: { weight: { gt: 4 } },
                orderBy: { weight: "asc" },
                limit: 2,
            },
        },
    },
};

/** Queries over tags and discussions. */
export const RELATED: Readonly<Record<string, Query>> = {
    tagged: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { tags: { name: "a" } },
        orderBy: { rank: "desc" },
        limit: 3,
    },
    untagged: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { NOT: { tags: {} }, state: { ne: "done" } },
    },
    either: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { OR: [{ tags: { name: "b" } }, { comments: { position: { lt: 2 } } }] },
    },
    busy: {
        table: project,
        scopes: ROUTES,
        relations,
        where: { tasks: { state: "open", comments: {} } },
        with: {
            tasks: {
                orderBy: { rank: "asc" },
                limit: 2,
            },
        },
    },
    states: {
        table: task,
        scopes: ROUTES,
        relations,
        where: { tags: {} },
        aggregate: { groupBy: ["state"], values: { tasks: { function: "count" } } },
    },
    newest: {
        table: task,
        scopes: ROUTES,
        relations,
        aggregate: {
            groupBy: ["state"],
            values: {
                earliest: { function: "first", column: "rank", by: "points" },
                latest: { function: "last", column: "rank", by: "points" },
            },
        },
    },
};

/** A task's project's name. */
const PROJECT: Extras = { projectName: Expression.lookup("project", "name") };

/** Queries by the project's name. */
export const LOOKUPS: Readonly<Record<string, Query>> = {
    byProject: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: PROJECT,
        orderBy: { projectName: "asc", rank: "desc" },
        limit: 4,
    },
    named: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: PROJECT,
        where: { projectName: { ne: "x" }, state: { ne: "done" } },
    },
    counts: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: PROJECT,
        aggregate: { groupBy: ["projectName"], values: { tasks: { function: "count" } } },
    },
    commented: {
        table: comment,
        scopes: ROUTES,
        relations,
        extras: { taskRank: Expression.lookup("task", "rank") },
        orderBy: { taskRank: "desc" },
        limit: 3,
    },
};

/** Queries by rollups of related rows. */
export const ROLLUPS: Readonly<Record<string, Query>> = {
    busiest: {
        table: project,
        scopes: ROUTES,
        relations,
        extras: {
            open: Expression.rollup("count", "tasks", { where: { state: "open" } }),
            effort: Expression.rollup("sum", "tasks", { column: "points" }),
            average: Expression.rollup("avg", "tasks", { column: "points" }),
            top: Expression.rollup("max", "tasks", { column: "rank" }),
            first: Expression.rollup("min", "tasks", { column: "state" }),
            earliest: Expression.rollup("first", "tasks", { column: "state", by: "points" }),
            latest: Expression.rollup("last", "tasks", { column: "state", by: "points" }),
        },
        orderBy: { open: "desc", first: "asc" },
        limit: 3,
    },
    crowded: {
        table: project,
        scopes: ROUTES,
        relations,
        extras: { size: Expression.rollup("count", "tasks") },
        where: { size: { gt: 1 } },
    },
    discussed: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: { replies: Expression.rollup("count", "comments") },
        where: { replies: { gte: 1 } },
        orderBy: { replies: "desc" },
        limit: 4,
    },
    labelled: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: { labels: Expression.rollup("count", "tags") },
        aggregate: { groupBy: ["labels"], values: { tasks: { function: "count" } } },
    },
};

/** Queries of rows in the scopes selected rows are in: the tags of each project. */
export const WITHIN: Readonly<Record<string, Query>> = {
    folders: {
        table: project,
        scopes: ROUTES,
        relations,
        where: { name: { ne: "x" } },
        with: {
            tags: true,
        },
    },
};

/** Every query set at once. */
export const EVERYTHING: Readonly<Record<string, Query>> = {
    ...FILTERS,
    ...WINDOWS,
    ...TREE,
    ...TALLIES,
    ...PATHS,
    ...COMPUTED,
    ...RELATED,
    ...LOOKUPS,
    ...ROLLUPS,
    ...WITHIN,
};

/** Queries reading guarded columns of related rows, beside counts of the same rows. */
export const GUARDED: Readonly<Record<string, Query>> = {
    measured: {
        table: project,
        scopes: ROUTES,
        relations,
        extras: {
            count: Expression.rollup("count", "tasks"),
            effort: Expression.rollup("sum", "tasks", { column: "points" }),
            top: Expression.rollup("max", "tasks", { column: "rank" }),
            latest: Expression.rollup("last", "tasks", { column: "state", by: "points" }),
        },
        orderBy: { effort: "desc", count: "asc" },
        limit: 2,
    },
    costly: {
        table: project,
        scopes: ROUTES,
        relations,
        extras: { effort: Expression.rollup("sum", "tasks", { column: "points" }) },
        where: { effort: { gte: 3 } },
    },
    linked: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: {
            count: Expression.rollup("count", "tags"),
            first: Expression.rollup("min", "tags", { column: "name" }),
        },
        orderBy: { count: "desc", first: "asc" },
        limit: 6,
    },
    labelled: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: { count: Expression.rollup("count", "tags") },
        where: { count: { gte: 1 } },
    },
    grouped: {
        table: task,
        scopes: ROUTES,
        relations,
        extras: { count: Expression.rollup("count", "tags") },
        aggregate: { groupBy: ["count"], values: { tasks: { function: "count" } } },
    },
    nested: {
        table: project,
        scopes: ROUTES,
        relations,
        extras: {
            discussed: Expression.rollup("count", "tasks", {
                where: { comments: { position: { gte: 1 } } },
            }),
        },
        where: { tasks: { tags: { name: "a" } } },
    },
};

/** The visible rows of each table. */
const VISIBLE = new Map<Table, Condition>([
    [task, { isSecret: false }],
    [comment, { position: { ne: 5 } }],
    [tag, { name: { ne: "hidden" } }],
    [taskTag, { tagId: { ne: "g3" } }],
    [page, { rank: { ne: 7 } }],
]);

/** The titles of high-ranked tasks. */
const CONCEALED = new Map<Table, { readonly when: Condition; readonly columns: readonly string[] }>(
    [[task, { when: { rank: { gt: 7 } }, columns: ["title"] }]],
);

/** An audience seeing the visible rows without the concealed titles. */
export const AUDIENCE = new ConditionAudience(VISIBLE, CONCEALED);

/** An audience seeing fewer rows of each table, as after the end of a share. */
export const NARROW_AUDIENCE = new ConditionAudience(
    new Map<Table, Condition>([
        [project, { name: { ne: "a" } }],
        [task, { AND: [{ isSecret: false }, { rank: { lt: 5 } }] }],
        [comment, { position: { lt: 2 } }],
        [tag, { name: { ne: "hidden" } }],
        [taskTag, { tagId: "g0" }],
        [page, { rank: { lt: 4 } }],
    ]),
);

/** The same audience, deciding in memory. */
export const MEMORY_AUDIENCE = new ConditionAudience(VISIBLE, CONCEALED, { isInMemory: true });

/** The columns of related rows that a permission guards, given for some of the visible rows. */
const GUARDS = new Map<Table, Guard>([
    [task, { permission: "estimate", columns: ["points"], where: { rank: { lt: 5 } } }],
    [comment, { permission: "place", columns: ["position"], where: { position: { lt: 3 } } }],
    [tag, { permission: "read", columns: ["name"], where: { id: { ne: "g1" } } }],
    [taskTag, { permission: "link", columns: ["tagId"], where: { tagId: { ne: "g0" } } }],
]);

/** An audience given the guarded columns of some rows. */
export const GUARDED_AUDIENCE = new ConditionAudience(VISIBLE, new Map(), { guards: GUARDS });

/** The same audience, deciding in memory. */
export const GUARDED_MEMORY_AUDIENCE = new ConditionAudience(VISIBLE, new Map(), {
    guards: GUARDS,
    isInMemory: true,
});
