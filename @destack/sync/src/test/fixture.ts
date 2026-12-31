import { onTestFinished } from "@destack/test";
import {
    bigint,
    binary,
    boolean,
    defineRelations,
    defineTable,
    identifier,
    index,
    integer,
    json,
    text,
    textEnum,
    type Database,
    type Relation,
    Relations,
    type Table,
    uniqueIndex,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase, type TestDatabaseOptions } from "@destack/db/test";
import type { Replica } from "../replica/replica.ts";
import { Subject } from "../call/subject.ts";
import { replicaTables } from "../replica/table.ts";
import type { Prediction } from "../prediction/prediction.ts";
import type { Page } from "../query/page.ts";
import { schema } from "@destack/schema";
import type { Simulation } from "@destack/environment/simulation";

/** When every test's clock starts: 1 October 2026, UTC. */
export const START = Date.UTC(2026, 9, 1);

/** Define the notes' table, another object each time. */
export const defineNote = () =>
    defineTable(
        "note",
        {
            /** The note identity. */
            id: text("id").primaryKey(),
            /** The title. */
            title: text("title").notNull(),
            /** The folder the note lives in. */
            scope: text("scope").notNull(),
            /** An optional subtitle. */
            subtitle: text("subtitle"),
            /** An exact counter beyond the safe integer range. */
            views: bigint("views").notNull(),
            /** Structured labels. */
            labels: json("labels", schema.array(schema.string())).notNull(),
            /** The last edit time. */
            editedAt: integer("edited_at").notNull(),
            /** Attached bytes, logged and synced in base64 form. */
            attachment: binary("attachment"),
        },
        { log: {} },
    );

/** Test notes. */
export const note = defineNote();

/** Assets with required binary content and a required secret outside the log. */
export const asset = defineTable(
    "asset",
    {
        /** The asset identity. */
        id: text("id").primaryKey(),
        /** The folder the asset lives in. */
        scope: text("scope").notNull(),
        /** The required binary content. */
        content: binary("content").notNull(),
        /** The required secret, left out of the log. */
        secret: text("secret").notNull().sensitive(),
    },
    { log: {} },
);

/** Projects with tasks. */
export const project = defineTable(
    "project",
    {
        /** The project identity. */
        id: text("id").primaryKey(),
        /** The folder the project lives in. */
        scope: text("scope").notNull(),
        /** The name. */
        name: text("name").notNull(),
    },
    { log: {} },
);

/** Tasks of projects. */
export const task = defineTable(
    "task",
    {
        /** The task identity. */
        id: text("id").primaryKey(),
        /** The folder the task lives in. */
        scope: text("scope").notNull(),
        /** The project the task belongs to. */
        projectId: text("project_id"),
        /** The state. */
        state: textEnum("state", ["open", "doing", "done"]).notNull(),
        /** The rank within lists. */
        rank: integer("rank").notNull(),
        /** The estimate. */
        points: integer("points"),
        /** The title, concealed from some audiences. */
        title: text("title"),
        /** Whether only the audience's insiders see the task. */
        isSecret: boolean("is_secret").notNull(),
    },
    {
        log: {},
        constraints: (table) => [
            index("task_project").on(table.projectId, table.rank),
            index("task_rank").on(table.scope, table.rank),
            index("task_queue").on(table.scope, table.state, table.points, table.rank),
        ],
    },
);

/** Comments on tasks. */
export const comment = defineTable(
    "comment",
    {
        /** The comment identity. */
        id: text("id").primaryKey(),
        /** The folder the comment lives in. */
        scope: text("scope").notNull(),
        /** The task commented on. */
        taskId: text("task_id"),
        /** The creation order. */
        position: integer("position").notNull(),
    },
    {
        log: {},
        constraints: (table) => [index("comment_task").on(table.taskId, table.position)],
    },
);

/** Tags of tasks. */
export const tag = defineTable(
    "tag",
    {
        /** The tag's key. */
        id: text("id").primaryKey(),
        /** The folder the tag lives in. */
        scope: text("scope").notNull(),
        /** The tag's name. */
        name: text("name").notNull(),
    },
    { log: {} },
);

/** Labels of a folder, each name once per folder. */
export const label = defineTable(
    "label",
    {
        /** The label's key. */
        id: text("id").primaryKey(),
        /** The folder the label lives in. */
        scope: text("scope").notNull(),
        /** The label's name, unique in its folder. */
        name: text("name").notNull(),
    },
    { log: {}, constraints: (table) => [uniqueIndex("label_name").on(table.scope, table.name)] },
);

/** Members of a folder, each subject once per folder. */
export const member = defineTable(
    "member",
    {
        /** The membership's key. */
        id: text("id").primaryKey(),
        /** The folder the member belongs to. */
        scope: text("scope").notNull(),
        /** The package of the member. */
        memberPackageId: identifier("member_package_id", "package").notNull(),
        /** The type of the member. */
        memberType: text("member_type").notNull(),
        /** The scope of the member. */
        memberScope: text("member_scope").notNull(),
        /** The identifier of the member. */
        memberId: text("member_id").notNull(),
        /** The relation whose members the member is, absent for one principal. */
        memberRelation: text("member_relation"),
    },
    {
        log: {},
        composites: { member: Subject.composite("member") },
        constraints: (table) => [
            uniqueIndex("member_subject").on(
                table.scope,
                table.memberPackageId,
                table.memberType,
                table.memberScope,
                table.memberId,
            ),
        ],
    },
);

/** The tags of tasks: one row per task and tag. */
export const taskTag = defineTable(
    "task_tag",
    {
        /** The row's key. */
        id: text("id").primaryKey(),
        /** The folder the row lives in. */
        scope: text("scope").notNull(),
        /** The tagged task. */
        taskId: text("task_id").notNull(),
        /** The tag. */
        tagId: text("tag_id").notNull(),
    },
    {
        log: {},
        constraints: (table) => [
            index("task_tag_task").on(table.taskId),
            index("task_tag_tag").on(table.tagId),
        ],
    },
);

/** Pages nested under other pages through their parent. */
export const page = defineTable(
    "page",
    {
        /** The page's key. */
        id: text("id").primaryKey(),
        /** The folder the page lives in. */
        scope: text("scope").notNull(),
        /** The page above, absent for a root. */
        parentId: text("parent_id"),
        /** What the page is, absent for a plain one. */
        kind: textEnum("kind", ["note", "list"]),
        /** The page's rank among its siblings. */
        rank: integer("rank").notNull(),
    },
    {
        log: {},
        tree: { id: "id", scope: "scope", parent: "parentId" },
        constraints: (table) => [index("page_parent").on(table.parentId)],
    },
);

/** A page's pages below it, through the page tree. */
const BELOW: Relation = {
    table: page,
    cardinality: "many",
    on: { kind: "descendants", column: "parentId" },
};

/** The relations the test queries name. */
export const relations = Relations.merge(
    defineRelations({ project, task, comment, tag, taskTag }, (relate) => ({
        project: {
            tasks: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
            stats: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
            scores: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
            size: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
            states: relate.many.task({ from: relate.project.id, to: relate.task.projectId }),
            tags: relate.many.tag({ from: relate.project.id, to: relate.tag.scope }),
        },
        task: {
            project: relate.one.project({ from: relate.task.projectId, to: relate.project.id }),
            comments: relate.many.comment({ from: relate.task.id, to: relate.comment.taskId }),
            tags: relate.many.tag({
                from: relate.task.id.through(relate.taskTag.taskId),
                to: relate.tag.id.through(relate.taskTag.tagId),
            }),
            count: relate.many.tag({
                from: relate.task.id.through(relate.taskTag.taskId),
                to: relate.tag.id.through(relate.taskTag.tagId),
            }),
        },
        comment: {
            task: relate.one.task({ from: relate.comment.taskId, to: relate.task.id }),
        },
    })),
    new Relations(
        new Map([
            [
                page,
                {
                    below: BELOW,
                    size: BELOW,
                    deep: BELOW,
                    above: {
                        table: page,
                        cardinality: "many",
                        on: { kind: "ancestors", column: "parentId" },
                    },
                },
            ],
        ]),
    ),
);

/** The tables of each test database. */
export const TABLES = [note, project, task, comment, tag, taskTag, page, ...replicaTables];

/** The node a test database runs as in its test's world. */
const DATABASE_NODE = "database";

/** Commit one statement in a transaction of its own. */
export async function commit(
    database: DatabaseConnection,
    statement: (transaction: DatabaseConnection) => PromiseLike<unknown>,
): Promise<void> {
    await database.transaction(async (transaction) => await statement(transaction));
}

/** Open a migrated test database in the test's world, closed after the test. */
export async function open(
    options: Pick<TestDatabaseOptions, "dialect"> & {
        /** The test's world. */
        readonly simulation: Simulation;
        /** The tables, the project's by default. */
        readonly tables?: readonly Table[];
    },
): Promise<TestDatabase["database"]> {
    // create it in the test's world, closing it after the test
    const { simulation, tables = TABLES, ...rest } = options;
    const environment = simulation.environment(DATABASE_NODE);
    const test = await TestDatabase.create(tables, { ...rest, environment, isMigrated: true });
    onTestFinished(() => test.close());

    return test.database;
}

/** Open a migrated replica database in the test's world, without trees and references. */
export async function openReplica(options: {
    /** The test's world. */
    readonly simulation: Simulation;
    /** The tables, the project's by default. */
    readonly tables?: Database | readonly Table[];
}): Promise<TestDatabase["database"]> {
    // create it in the test's world, closing it after the test
    const { simulation, tables = TABLES } = options;
    const environment = simulation.environment(DATABASE_NODE);
    const test = await TestDatabase.create(tables, {
        environment,
        isMigrated: true,
        isReplica: true,
    });
    onTestFinished(() => test.close());

    return test.database;
}

/** A note with exact, structured and binary values. */
export const first = {
    id: "a",
    title: "First",
    scope: "inbox",
    subtitle: null,
    views: 9_007_199_254_740_993n,
    labels: ["draft"],
    editedAt: 1790244000123,
    attachment: new Uint8Array([1, 2, 3]),
};

/** Take pages from a subscription until one satisfies a condition. */
export async function take(
    pages: AsyncGenerator<Page>,
    isLast: (page: Page) => boolean,
): Promise<Page[]> {
    const taken: Page[] = [];
    for await (const read of pages) {
        taken.push(read);
        if (isLast(read)) {
            await pages.return(undefined);
        }
    }

    return taken;
}

/** Read a generator's next value, refusing its end. */
export async function nextValue<Value>(generator: AsyncGenerator<Value, unknown>): Promise<Value> {
    const read = await generator.next();
    if (read.done === true) {
        throw new TypeError("the generator ended");
    }

    return read.value;
}

/** Apply pages to a replica as one stream. */
export async function replicate(
    replica: Replica,
    database: DatabaseConnection,
    pages: readonly Page[],
    prediction?: Prediction,
): Promise<void> {
    const applied = replica.apply(database, pages, {
        isHome: () => false,
        ...(prediction === undefined ? {} : { prediction }),
    });
    while ((await applied.next()).done !== true) {
        // apply each page in order
    }
}

/** Read pages from a subscription until one satisfies a condition. */
export async function until(
    pages: AsyncGenerator<Page>,
    condition: (page: Page) => boolean,
): Promise<Page[]> {
    const read: Page[] = [];
    for (let next = await pages.next(); next.done !== true; next = await pages.next()) {
        read.push(next.value);
        if (condition(next.value)) {
            break;
        }
    }

    return read;
}
