import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    blob,
    boolean,
    defineTable,
    index,
    integer,
    json,
    real,
    sql,
    text,
    uniqueIndex,
    asc,
    check,
    DatabaseError,
    defineDatabase,
    eq,
    TABLE,
    unique,
} from "../index.ts";
import { Change } from "../log/change.ts";
import { PackageVersion } from "@destack/package";
import { present, schema, Version } from "@destack/schema";
import { type Table } from "../table/table.ts";
import type { Column } from "../table/column.ts";
import { qualify } from "../table/namespace.ts";
import { mergeStates } from "./merge.ts";
import { DatabaseHandle } from "../database/handle.ts";
import { applyPlan } from "./apply.ts";
import { TestDatabase } from "../test/database.ts";
import { post, remark, section } from "../dependent/test/fixture.ts";
import { placed } from "../sql/index.ts";
import { declareState, ENGINE, readState } from "./state.ts";
import { DATABASE_MANAGER, STAMP, STATE } from "../log/format.ts";
import { LOG_EPOCH } from "../log/schema.ts";
import type { TablePlan } from "./plan.ts";
import { Expression } from "../expression/expression.ts";
import { ResourceError } from "@destack/resource/error";
import { testSimulation } from "@destack/test/world";
import type { DatabaseConnection } from "../database/connection.ts";
import { TEST_SCOPE } from "../test/database.ts";

/** This package's current release, which the tables migrating to the next release start from. */
const CURRENT_RELEASE = { package: { ...import.meta.destack.package, version: "2026.10.0" } };

/** The fields of a stored state that release 2026.12.213 reads, refusing any other. */
const EARLIER_FIELDS = [
    "package",
    "table",
    "properties",
    "isReplicated",
    "log",
    "logTriggerKey",
    "restore",
    "multikeyIndexes",
    "aggregates",
    "dependents",
    "fullText",
    "fullTextCacheKey",
    "globalIndexes",
    "predefined",
    "moved",
    "bridges",
    "conversions",
    "engine",
];

/** Folders with documents, as first released. */
const folderOne = defineTable(
    "folder",
    {
        id: text("id").primaryKey(),
        extra: text("extra"),
    },
    {},
    CURRENT_RELEASE,
);

/** Folders after dropping their extra column. */
const folderTwo = defineTable(
    "folder",
    {
        id: text("id").primaryKey(),
    },
    {},
    CURRENT_RELEASE,
);

/** Notes searched by their title. */
const searchedNote = defineTable(
    "searched_note",
    {
        id: text("id").primaryKey(),
        title: text("title").notNull(),
    },
    { log: {}, fullText: ["title"] },
    CURRENT_RELEASE,
);

/** Documents referencing their folder. */
const document = defineTable(
    "document",
    {
        id: text("id").primaryKey(),
        folderId: text("folder_id")
            .notNull()
            .references(() => folderTwo.id),
    },
    {},
    CURRENT_RELEASE,
);

/** Pages, each in a folder. */
const page = defineTable(
    "page",
    {
        id: text("id").primaryKey(),
        folderId: text("folder_id")
            .notNull()
            .references(() => folderTwo.id),
    },
    {},
    CURRENT_RELEASE,
);

/** Albums naming their cover photo, which the photos' album references back. */
const album = defineTable(
    "album",
    {
        id: text("id").primaryKey(),
        coverId: text("cover_id").references((): Column => photo.id),
    },
    {},
    CURRENT_RELEASE,
);

/** Photos referencing their album. */
const photo = defineTable(
    "photo",
    {
        id: text("id").primaryKey(),
        albumId: text("album_id")
            .notNull()
            .references(() => album.id),
    },
    {},
    CURRENT_RELEASE,
);

/** Another package's release, declaring its documents' attachments. */
const ATTACHMENT_RELEASE = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000f1",
        name: "@example/attachment",
        version: "2026.10.0",
    }),
};

/** Attachments of another package, referencing their document. */
const attachment = defineTable(
    "attachment",
    {
        id: text("id").primaryKey(),
        documentId: text("document_id")
            .notNull()
            .references(() => document.id),
    },
    {},
    ATTACHMENT_RELEASE,
);

/** Logged comments of another package. */
const comment = defineTable(
    "comment",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        body: text("body").notNull(),
    },
    { log: {} },
    ATTACHMENT_RELEASE,
);

/** Labels whose codes may repeat. */
const labelPlain = defineTable(
    "label",
    {
        id: text("id").primaryKey(),
        code: text("code").notNull(),
    },
    {},
    CURRENT_RELEASE,
);

/** Labels with unique codes. */
const labelUnique = defineTable(
    "label",
    {
        id: text("id").primaryKey(),
        code: text("code").notNull().unique(),
    },
    {},
    CURRENT_RELEASE,
);

/** Tasks as first released. */
const taskOne = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        name: text("name").notNull(),
        urgent: integer("urgent").notNull(),
        note: text("note"),
    },
    { log: {} },
    CURRENT_RELEASE,
);

/** Tasks after renaming name to title, dropping the note and adding a due time and index. */
const taskTwo = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        moved: { columns: { title: "name" } },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    CURRENT_RELEASE,
);

/** This package's version in its current release. */
const CURRENT_VERSION = CURRENT_RELEASE.package.version;

/** The version of this package's next release, the one after the current. */
const NEXT_VERSION = Version.next(CURRENT_VERSION);

/** This package's next release, declaring the converted tasks. */
const NEXT_RELEASE = { package: { ...CURRENT_RELEASE.package, version: NEXT_VERSION } };

/** Tasks after converting the urgent flag into a priority, in the next release. */
const taskThree = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        priority: text("priority").notNull().default("normal"),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: {
            2: {
                priority: Expression.case(
                    Expression.column("urgent"),
                    [{ when: 1, then: Expression.literal("high") }],
                    Expression.literal("normal"),
                ),
            },
        },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Tasks after dropping the urgent flag in an edition that assigns nothing, in the next release. */
const taskDropped = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: { 2: {} },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Workloads of the current release, each described by its entry. */
const workloadOne = defineTable(
    "workload",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        name: text("name").notNull(),
        description: json("description", schema.object({ entry: schema.string() })).notNull(),
    },
    { log: {} },
    CURRENT_RELEASE,
);

/** Workloads of the next release, their descriptions converted to name each one's kind. */
const workloadTwo = defineTable(
    "workload",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        name: text("name").notNull(),
        description: json(
            "description",
            schema.object({ kind: schema.string(), entry: schema.string() }),
        ).notNull(),
    },
    {
        log: {},
        convert: {
            2: {
                description: Expression.object({
                    kind: Expression.case(
                        Expression.column("name"),
                        [{ when: "hooks", then: Expression.literal("hook") }],
                        Expression.literal("call"),
                    ),
                    entry: Expression.path(Expression.column("description"), "entry"),
                }),
            },
        },
    },
    NEXT_RELEASE,
);

/** Tasks after adding a list, which earlier tasks are on none of, in the next release. */
const taskListed = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        dueAt: integer("due_at"),
        listId: text("list_id"),
    },
    {
        log: {},
        convert: { 2: { listId: Expression.literal(null) } },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Tasks after adding a required list, which a conversion to null cannot fill. */
const taskRequiredList = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        dueAt: integer("due_at"),
        listId: text("list_id").notNull().default("inbox"),
    },
    {
        log: {},
        convert: { 2: { listId: Expression.literal(null) } },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Tasks declaring the urgent flag as text. */
const taskText = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        name: text("name").notNull(),
        urgent: text("urgent").notNull(),
        note: text("note"),
    },
    {},
    CURRENT_RELEASE,
);

/** Tasks with an unfillable required column. */
const taskUnfilled = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        name: text("name").notNull(),
        urgent: integer("urgent").notNull(),
        note: text("note"),
        owner: text("owner").notNull(),
    },
    {},
    CURRENT_RELEASE,
);

/** Units with the predefined rows every database has, in a logged table. */
const unit = defineTable(
    "unit",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        name: text("name").notNull(),
        factor: integer("factor").notNull(),
        aliases: json("aliases", schema.array(schema.string())).notNull(),
    },
    {
        log: {},
        predefined: [
            { id: "metre", scope: "si", name: "Metre", factor: 1, aliases: ["m"] },
            { id: "kilometre", scope: "si", name: "Kilometre", factor: 1000, aliases: ["km"] },
        ],
    },
    CURRENT_RELEASE,
);

/** Notes with a log of their own, beside the tasks. */
const note = defineTable(
    "note",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        body: text("body").notNull(),
    },
    { log: {} },
    CURRENT_RELEASE,
);

/** List which of some tables a plan's statements drop or create triggers of. */
function triggered(statements: readonly string[], tables: readonly Table[]): string[] {
    const triggers = statements.filter((statement) => statement.includes("TRIGGER"));

    return tables
        .map((declaration) => table(declaration))
        .filter((name) => triggers.some((statement) => statement.includes(`"${name}`)));
}

test("reinstall changed triggers", async () => {
    // create the tasks, then add the notes beside them
    const database = await open([taskOne, note]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    const added = await database.migrate([taskOne, note], { scope: TEST_SCOPE });

    // install the notes' persistent triggers on PostgreSQL, and none for lazy SQLite log triggers
    const isPersistent = database.dialect !== "sqlite";
    expect({
        dropped: triggered(added.before, [taskOne, note]),
        created: triggered(added.after, [taskOne, note]),
    }).toEqual({ dropped: [], created: isPersistent ? [table(note)] : [] });

    // drop and install the tasks' persistent triggers once their table changes, leaving the notes' in place
    const changed = await database.migrate([taskTwo, note], { scope: TEST_SCOPE });
    expect({
        dropped: triggered(changed.before, [taskOne, note]),
        created: triggered(changed.after, [taskOne, note]),
    }).toEqual({
        dropped: [table(taskOne)],
        created: isPersistent ? [table(taskOne)] : [],
    });
});

test("reinstall triggers of another key", async () => {
    // store the notes' state with the trigger key of an earlier release
    const database = await open([taskOne, note]);
    await database.migrate([taskOne, note], { scope: TEST_SCOPE });
    const name = table(note);
    const read = async () => {
        const [row] = await database.execute(
            sql`SELECT state FROM ${sql.relation(STATE)} WHERE "table" = ${name}`,
            schema.object({ state: schema.string() }),
        );

        return schema
            .looseObject({ logTriggerKey: schema.number() })
            .parse(JSON.parse(present(row, "the notes' state").state));
    };
    const current = await read();
    const earlier = { ...current, logTriggerKey: current.logTriggerKey - 1 };
    await database.transaction(async (transaction) => {
        await transaction.run(
            sql`UPDATE ${sql.relation(STATE)} SET state = ${JSON.stringify(earlier)} WHERE "table" = ${name}`,
        );
        await transaction.run(sql`DELETE FROM ${sql.relation(STAMP)}`);
    });

    // replace the notes' triggers without a step, and record the declared key
    const isPersistent = database.dialect !== "sqlite";
    const replaced = await database.migrate([taskOne, note], { scope: TEST_SCOPE });
    expect({
        steps: review(replaced),
        dropped: triggered(replaced.before, [taskOne, note]),
        created: triggered(replaced.after, [taskOne, note]),
        stored: await read(),
    }).toEqual({
        steps: [],
        dropped: [name],
        created: isPersistent ? [name] : [],
        stored: current,
    });
});

test("drop the triggers of retired aggregates", async () => {
    // record an aggregate an earlier release kept on the notes, with its trigger
    const database = await open([note]);
    await database.migrate([note], { scope: TEST_SCOPE });
    const name = table(note);
    const prefix = `${name}__${name}_body`;
    const [row] = await database.execute(
        sql`SELECT state FROM ${sql.relation(STATE)} WHERE "table" = ${name}`,
        schema.object({ state: schema.string() }),
    );
    const aggregate = { table: name, column: "body", id: "id", source: name, key: "id" };
    const recorded = {
        ...schema
            .record(schema.string(), schema.unknown())
            .parse(JSON.parse(present(row, "the notes' state").state)),
        aggregates: [{ ...aggregate, where: [], function: "count" }],
    };
    await database.transaction(async (transaction) => {
        await transaction.run(
            sql`UPDATE ${sql.relation(STATE)} SET state = ${JSON.stringify(recorded)} WHERE "table" = ${name}`,
        );
        await transaction.run(sql`DELETE FROM ${sql.relation(STAMP)}`);
    });
    await installTrigger(database, prefix, name);

    // stop keeping it and drop its trigger once a release leaves it out, then plan nothing more
    const retired = await database.migrate([note], { scope: TEST_SCOPE });
    const again = await database.migrate([note], { scope: TEST_SCOPE });
    expect({
        steps: review(retired),
        triggers: await installed(database, prefix),
        again: review(again),
    }).toEqual({
        steps: [`safe delete table/${name}/aggregate/body: stop keeping body from ${name}`],
        triggers: [],
        again: [],
    });
});

/** Install a trigger under an aggregate's names, as an earlier release did. */
async function installTrigger(database: DatabaseConnection, prefix: string, name: string) {
    // install one SQLite trigger, or the PostgreSQL function with its trigger
    const trigger = sql.identifier(`${prefix}_maintain`);
    const maintain = sql.relation(`${prefix}_maintain`);
    const statements =
        TestDatabase.target() === "sqlite"
            ? [
                  sql`CREATE TRIGGER ${sql.identifier(`${prefix}_insert`)} AFTER INSERT ON ${sql.relation(name)} BEGIN SELECT 1; END`,
              ]
            : [
                  sql`CREATE FUNCTION ${maintain}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`,
                  sql`CREATE TRIGGER ${trigger} AFTER INSERT ON ${sql.relation(name)} FOR EACH ROW EXECUTE FUNCTION ${maintain}()`,
              ];
    await database.transaction(async (transaction) => {
        for (const statement of statements) {
            await transaction.run(statement);
        }
    });
}

/** List the installed triggers whose names start with a prefix. */
async function installed(database: DatabaseConnection, prefix: string): Promise<string[]> {
    const listed =
        TestDatabase.target() === "sqlite"
            ? sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE ${`${prefix}%`}`
            : sql`SELECT tgname AS name FROM pg_trigger WHERE tgname LIKE ${`${prefix}%`}`;
    const rows = await database.execute(listed, schema.object({ name: schema.string() }));

    return rows.map((each) => each.name);
}

/** The outbox queueing rows for their global indexes' home. */
const outbox = defineTable(
    "outbox",
    {
        requestId: text("request_id").primaryKey(),
        objectId: text("object_id").primaryKey(),
        objectScope: text("object_scope").notNull(),
        owner: text("owner").notNull(),
        index: text("index").notNull(),
        expiresAt: integer("expires_at").notNull(),
    },
    {},
    CURRENT_RELEASE,
);

/** Declare the columns of members with handles. */
function memberColumns() {
    return {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        handle: text("handle").notNull(),
    };
}

/** Members with handles, as first released without a global index. */
const memberOne = defineTable("member", memberColumns(), {}, CURRENT_RELEASE);

/** Members whose handles a global index keeps unique. */
const memberTwo = defineTable(
    "member",
    memberColumns(),
    {
        globalIndexes: () => [
            {
                name: "member/handle",
                declaration: '{"on":["handle"]}',
                id: "id",
                scope: "scope",
                outbox,
            },
        ],
    },
    CURRENT_RELEASE,
);

/** Members whose global index folds the handles' hyphens. */
const memberThree = defineTable(
    "member",
    memberColumns(),
    {
        globalIndexes: () => [
            {
                name: "member/handle",
                declaration: '{"fold":"hyphens","on":["handle"]}',
                id: "id",
                scope: "scope",
                outbox,
            },
        ],
    },
    CURRENT_RELEASE,
);

/** Open an empty test database. */
async function open(tables: readonly Table[], simulation = testSimulation()) {
    const storage = await TestDatabase.create(tables, {
        environment: simulation.environment("test"),
    });
    onTestFinished(() => storage.close());

    return storage.database;
}

/** List the tables a database has applied state for, by name. */
async function appliedTables(database: Awaited<ReturnType<typeof open>>): Promise<string[]> {
    const rows = await database.execute(
        sql`SELECT "table" FROM ${sql.relation(STATE)} ORDER BY "table"`,
        schema.object({ table: schema.string() }),
    );

    return rows.map((row) => row.table);
}

/** Summarize a plan's steps. */
function review(plan: TablePlan) {
    return plan.steps.map((step) => `${step.risk} ${step.action} ${step.target}: ${step.detail}`);
}

/** Declare one release of the main database over its tables. */
function release(tables: readonly Table[]) {
    return defineDatabase({ name: "main", tables });
}

test("create tables once", async () => {
    const database = await open([taskOne]);

    // create the table, then find the database current
    const plan = await database.migrate([taskOne], { scope: TEST_SCOPE });
    expect(review(plan)).toEqual([`safe create table/${table(taskOne)}: create table`]);
    expect(
        review(
            await database.plan(
                { declared: declareState([taskOne], TestDatabase.target()) },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([]);
});

test("write predefined rows once", async () => {
    const database = await open([unit]);

    // create the table and upsert its predefined rows
    const plan = await database.migrate([unit], { scope: TEST_SCOPE });
    expect(review(plan)).toEqual([
        `safe create table/${table(unit)}: create table`,
        `safe update table/${table(unit)}/predefined: keep 2 predefined rows`,
    ]);
    expect(await database.select().from(unit).orderBy(unit.id)).toEqual([
        { id: "kilometre", scope: "si", name: "Kilometre", factor: 1000, aliases: ["km"] },
        { id: "metre", scope: "si", name: "Metre", factor: 1, aliases: ["m"] },
    ]);

    // log only rows written after, and plan nothing once migrated
    await database.transaction((transaction) =>
        transaction
            .insert(unit)
            .values({
                id: "mile",
                scope: "imperial",
                name: "Mile",
                factor: 1609,
                aliases: ["mi"],
            })
            .execute(),
    );
    const changes = await database.log.read({ tables: [unit], after: 0 });
    expect(changes.changes.map((change) => change.key)).toEqual([{ id: "mile" }]);
    expect(
        review(
            await database.plan(
                { declared: declareState([unit], TestDatabase.target()) },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([]);
});

test("keep tables a manager leaves", async () => {
    const database = await open([]);
    await database.migrate([labelPlain], { scope: TEST_SCOPE });
    await database.migrate([taskOne], { scope: TEST_SCOPE, manager: "tasks" });

    // change the labels, leaving the tasks of their manager
    const kept = await database.migrate([labelUnique], { scope: TEST_SCOPE });
    expect(review(kept)).toEqual([
        TestDatabase.target() === "sqlite"
            ? `fallible replace table/${table(labelUnique)}: rebuild table: constraints`
            : `fallible create table/${table(labelUnique)}/constraint/${table(labelUnique)}_code_unique: add constraint ${table(labelUnique)}_code_unique`,
    ]);
    expect(await database.unapplied([taskOne, labelUnique])).toEqual([]);

    // keep the tasks once their manager leaves every table of their package out, as an uninstall keeps data
    const left = await database.migrate([], { scope: TEST_SCOPE, manager: "tasks" });
    expect({ steps: review(left), unapplied: await database.unapplied([taskOne]) }).toEqual({
        steps: [],
        unapplied: [],
    });

    // find them again when the manager declares them once more, as a reinstall does
    const again = await database.migrate([taskOne], { scope: TEST_SCOPE, manager: "tasks" });
    expect(review(again)).toEqual([]);

    // drop them once a data deletion purges their package
    const purged = await database.migrate([], {
        scope: TEST_SCOPE,
        manager: "tasks",
        purged: [taskOne[TABLE].package.id],
    });
    expect(review(purged)).toEqual([`destructive delete table/${table(taskOne)}: drop table`]);
});

test("log a left package's tables once declared again", async () => {
    // apply the labels and another package's logged comments under one manager
    const database = await open([]);
    await database.migrate([labelPlain, comment], { scope: TEST_SCOPE, manager: "files" });

    // leave the comments out of a plan, then declare them again
    await database.migrate([labelUnique], { scope: TEST_SCOPE, manager: "files" });
    await database.migrate([labelUnique, comment], { scope: TEST_SCOPE, manager: "files" });

    // log a comment written after
    await database.transaction((transaction) =>
        transaction
            .insert(comment)
            .values({ id: "thanks", scope: TEST_SCOPE, body: "Thanks" })
            .execute(),
    );
    const logged = await database.log.read({ tables: [comment], after: 0 });
    expect(logged.changes.map((change) => change.key)).toEqual([{ id: "thanks" }]);
});

test("forget the tables a plan drops", async () => {
    // apply the posts with their dependent remarks and the searched notes of one manager
    const database = await open([]);
    const tables = [remark, post, searchedNote];
    await database.migrate(tables, { scope: TEST_SCOPE, manager: "files" });
    const names = new Set(tables.map((each) => each[TABLE].sqlName));
    const declared = () => {
        const { state } = database;
        const ours = (name: string) => names.has(name);

        return {
            tables: [...state.declared.keys()].filter(ours),
            dependent: [...state.dependent].filter(ours),
            fullText: [...state.fullText.keys()].filter(ours),
            deleted: [...(state.cascades.get("DELETE")?.keys() ?? [])].filter(ours),
            versioned: [...names].filter((name) => state.commits.isVersioned(name)),
        };
    };
    const before = declared();

    // purge their packages, which drops the tables and their declarations
    const purged = [...new Set(tables.map((each) => each[TABLE].package.id))];
    await database.migrate([], { scope: TEST_SCOPE, manager: "files", purged });
    expect({ before, after: declared() }).toEqual({
        before: {
            tables: [table(remark), table(post), table(searchedNote)],
            dependent: [table(post)],
            fullText: [table(searchedNote)],
            deleted: [table(remark), table(post), table(searchedNote)],
            versioned: [table(remark), table(post), table(searchedNote)],
        },
        after: { tables: [], dependent: [], fullText: [], deleted: [], versioned: [] },
    });
});

test("drop referencing tables first", async () => {
    // apply the folders and the pages referencing them, then leave both out of a release keeping the labels
    const database = await open([]);
    await database.migrate([folderTwo, page, labelPlain], { scope: TEST_SCOPE, manager: "files" });
    const dropped = await database.migrate([labelPlain], { scope: TEST_SCOPE, manager: "files" });

    // drop the pages first, as their foreign key blocks dropping the folders
    expect(review(dropped)).toEqual([
        `destructive delete table/${table(page)}: drop table`,
        `destructive delete table/${table(folderTwo)}: drop table`,
    ]);
});

test("drop tables with dependent triggers", async () => {
    // apply the posts and sections deleting their remarks, then purge the package
    const database = await open([]);
    const { id } = post[TABLE].package;
    const applied = { scope: TEST_SCOPE, manager: "posts", packages: [id] };
    await database.migrate([remark, post, section], applied);
    await database.migrate([], { ...applied, purged: [id] });

    expect(await database.unapplied([remark, post, section])).toEqual(
        [remark, post, section].map(table),
    );
});

test("refuse dropping a table that a staying table references", async () => {
    // apply the documents as one manager, and the attachments referencing them as another
    const tables = [folderOne, document, attachment];
    const database = await open([]);
    const documented = {
        manager: "documents",
        packages: [folderOne[TABLE].package.id, document[TABLE].package.id],
        scope: TEST_SCOPE,
    };
    const attached = {
        manager: "attachments",
        packages: [attachment[TABLE].package.id],
        scope: TEST_SCOPE,
    };
    await database.migrate(tables, documented);
    await database.migrate(tables, attached);

    // purge the documents, leaving the attachments
    const purged = [document[TABLE].package.id];
    const dropping = await refusal(database.migrate([folderOne], { ...documented, purged }));

    // refuse the plan with both tables, and keep them applied
    expect({ dropping, unapplied: await database.unapplied(tables) }).toEqual({
        dropping: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot reach the desired state: table/${table(document)}: table '${table(attachment)}' stays and references it`,
        ],
        unapplied: [],
    });
});

test("drop mutually referencing tables", async () => {
    // apply the albums and the photos referencing each other, then leave both out of a release keeping the labels
    const database = await open([]);
    await database.migrate([album, photo, labelPlain], { scope: TEST_SCOPE, manager: "photos" });
    const dropped = await database.migrate([labelPlain], { scope: TEST_SCOPE, manager: "photos" });

    // drop both, the keys between them first where each drop is checked
    const cover = `${table(album)}_cover_id_${table(photo)}_id_fk`;
    const owner = `${table(photo)}_album_id_${table(album)}_id_fk`;
    expect(review(dropped)).toEqual([
        ...(TestDatabase.target() === "sqlite"
            ? []
            : [
                  `destructive delete table/${table(album)}/constraint/${cover}: drop foreign key ${cover}`,
                  `destructive delete table/${table(photo)}/constraint/${owner}: drop foreign key ${owner}`,
              ]),
        `destructive delete table/${table(album)}: drop table`,
        `destructive delete table/${table(photo)}: drop table`,
    ]);
    expect(await database.unapplied([labelPlain])).toEqual([]);
});

test("refuse foreign managers' tables", async () => {
    // apply the tasks as one manager, then declare them as another
    const database = await open([]);
    await database.migrate([taskOne], { scope: TEST_SCOPE, manager: "tasks" });
    const taking = await refusal(
        database.migrate([taskOne], { scope: TEST_SCOPE, manager: "labels" }),
    );

    // refuse the plan naming the tasks' manager, and keep them applied
    expect({ taking, unapplied: await database.unapplied([taskOne]) }).toEqual({
        taking: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot reach the desired state: table/${table(taskOne)}: manager 'tasks' applied it, and 'labels' plans it`,
        ],
        unapplied: [],
    });
});

test("drop indexed columns safely", async () => {
    // key machines by name among the unrevoked ones, then among the undeleted ones
    const revoked = defineTable(
        "machine",
        {
            id: text("id").primaryKey(),
            name: text("name").notNull(),
            revokedAt: integer("revoked_at"),
        },
        {
            constraints: (columns) => [
                uniqueIndex("machine_name")
                    .on(columns.name)
                    .where({ revokedAt: { isNull: true } }),
            ],
        },
        CURRENT_RELEASE,
    );
    const deleted = defineTable(
        "machine",
        {
            id: text("id").primaryKey(),
            name: text("name").notNull(),
            deletedAt: integer("deleted_at"),
        },
        {
            constraints: (columns) => [
                uniqueIndex("machine_name")
                    .on(columns.name)
                    .where({ deletedAt: { isNull: true } }),
            ],
        },
        CURRENT_RELEASE,
    );
    const database = await open([]);
    await database.migrate([revoked], { scope: TEST_SCOPE });
    await database.run(sql`INSERT INTO ${revoked} (id, name) VALUES ('a', 'laptop')`);

    // migrate, keeping the row and the index under its name on the new column
    await database.migrate([deleted], { scope: TEST_SCOPE });
    expect({
        unapplied: await database.unapplied([deleted]),
        rows: await database.select({ id: deleted.id, name: deleted.name }).from(deleted),
    }).toEqual({ unapplied: [], rows: [{ id: "a", name: "laptop" }] });
});

/** Build the columns of a machine table. */
function machineColumns() {
    return {
        id: text("id").primaryKey(),
        ownerId: text("owner_id").notNull(),
        ownerType: text("owner_type").notNull(),
        hostId: text("host_id").notNull(),
        hostType: text("host_type").notNull(),
    };
}

test("replace indexes over existing rows", async () => {
    // declare an index and a unique constraint, then others over the same columns
    const before = defineTable(
        "machine",
        machineColumns(),
        {
            constraints: (columns) => [
                index("machine_host").on(columns.hostType, columns.hostId),
                unique("machine_one").on(columns.ownerType, columns.ownerId),
            ],
        },
        CURRENT_RELEASE,
    );
    const after = defineTable(
        "machine",
        machineColumns(),
        {
            constraints: (columns) => [
                index("machine_host_id").on(columns.hostId),
                unique("machine_one").on(columns.ownerId, columns.ownerType),
            ],
        },
        CURRENT_RELEASE,
    );
    const database = await open([]);
    await database.migrate([before], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${before} (id, owner_id, owner_type, host_id, host_type) VALUES ('a', 'ada', 'user', 'lab', 'space')`,
    );

    // migrate, then find nothing left to change
    const plan = await database.migrate([after], { scope: TEST_SCOPE });
    const again = await database.migrate([after], { scope: TEST_SCOPE });
    expect({
        plan: review(plan),
        again: review(again),
        rows: await database.select().from(after),
        refused: await refusal(
            database.run(
                sql`INSERT INTO ${after} (id, owner_id, owner_type, host_id, host_type) VALUES ('b', 'ada', 'user', 'lab', 'space')`,
            ),
        ),
    }).toEqual({
        plan:
            TestDatabase.target() === "sqlite"
                ? [`fallible replace table/${table(after)}: rebuild table: constraints`]
                : [
                      `safe delete table/${table(after)}/constraint/${indexName(after, "machine_one")}: drop constraint ${indexName(after, "machine_one")}`,
                      `safe delete table/${table(after)}/index/${indexName(after, "machine_host")}: drop index ${indexName(after, "machine_host")}`,
                      `fallible create table/${table(after)}/constraint/${indexName(after, "machine_one")}: add constraint ${indexName(after, "machine_one")}`,
                      `safe create table/${table(after)}/index/${indexName(after, "machine_host_id")}: create index ${indexName(after, "machine_host_id")}`,
                  ],
        again: [],
        rows: [{ id: "a", ownerId: "ada", ownerType: "user", hostId: "lab", hostType: "space" }],
        refused: ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
    });
});

test("rename drop add and index columns", async () => {
    const database = await open([taskTwo]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskOne))} (id, scope, name, urgent, note) VALUES ('a', 'inbox', 'Plan', 1, 'old')`,
            ),
    );

    // classify the rename, addition and dropped note
    const plan = await database.plan(
        { declared: declareState([taskTwo], TestDatabase.target()) },
        DATABASE_MANAGER,
    );
    expect(review(plan)).toEqual(
        TestDatabase.target() === "sqlite"
            ? [
                  `backward-incompatible rename table/${table(taskTwo)}/column/title: rename column name to title`,
                  `destructive replace table/${table(taskTwo)}: rebuild table: add due_at, drop note`,
              ]
            : [
                  `backward-incompatible rename table/${table(taskTwo)}/column/title: rename column name to title`,
                  `safe create table/${table(taskTwo)}/column/due_at: add column due_at`,
                  `safe create table/${table(taskTwo)}/index/${indexName(taskTwo, "task_due")}: create index ${indexName(taskTwo, "task_due")}`,
                  `destructive delete table/${table(taskTwo)}/column/note: drop column note`,
              ],
    );

    // move the row's value to the renamed column
    await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);
    expect(await database.select().from(taskTwo)).toEqual([
        { id: "a", scope: "inbox", title: "Plan", urgent: 1, dueAt: null },
    ]);
    expect(
        review(
            await database.plan(
                { declared: declareState([taskTwo], TestDatabase.target()) },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([]);
});

test("convert and log rows", async () => {
    const database = await open([taskThree]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL), ('b', 'inbox', 'Ship', 0, 5)`,
            ),
    );
    const before = (await database.log.position()).sequence;

    // convert every row by the next release's conversion
    const plan = await database.migrate([taskThree], { scope: TEST_SCOPE });
    expect(review(plan)).toEqual([
        `safe create table/${table(taskThree)}/column/priority: add column priority`,
        `fallible convert table/${table(taskThree)}: convert rows to edition 2`,
    ]);
    expect(await database.select().from(taskThree).orderBy(taskThree.id)).toEqual([
        { id: "a", scope: "inbox", title: "Plan", urgent: 1, priority: "high", dueAt: null },
        { id: "b", scope: "inbox", title: "Ship", urgent: 0, priority: "normal", dueAt: 5 },
    ]);

    // log the conversion's update
    const changes = await database.log.read({ tables: [taskThree], after: before });
    expect(
        changes.changes.map((change) => [
            change.operation,
            change.key,
            Change.before(change)?.priority,
            Change.after(change)?.priority,
        ]),
    ).toEqual([["update", { id: "a" }, "normal", "high"]]);
});

/** Boxes of the current release, their size a text. */
const boxOne = defineTable(
    "box",
    { id: text("id").primaryKey(), scope: text("scope").notNull(), size: text("size").notNull() },
    { log: { retention: "history" } },
    CURRENT_RELEASE,
);

/** Boxes of the next release, their size a number. */
const boxTwo = defineTable(
    "box",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        size: integer("size").notNull(),
    },
    {
        log: { retention: "history" },
        convert: {
            2: {
                size: Expression.literal(1),
            },
        },
    },
    NEXT_RELEASE,
);

test("start the log of a converted table", async () => {
    // write a box beside a task
    const database = await open([boxOne, taskTwo]);
    await database.migrate([boxOne, taskTwo], { scope: TEST_SCOPE });
    const task = { id: "a", scope: "inbox", title: "Plan", urgent: 1, dueAt: null };
    await database.transaction(async (transaction) => {
        await transaction.insert(boxOne).values({ id: "a", scope: "inbox", size: "5" }).execute();
        await transaction.insert(taskTwo).values(task).execute();
    });
    const earlier = await database.log.position();
    const before = earlier.sequence;

    // refuse the changes before the conversion and its own, leaving those of the task
    await database.migrate([boxTwo, taskTwo], { scope: TEST_SCOPE });
    const after = (await database.log.position()).sequence;
    const read = async (sequence: number) =>
        await database.log.read({ tables: [boxTwo], after: sequence });
    expect({
        refused: [await refusal(read(0)), await refusal(read(before))],
        created: await database.log.created(boxTwo, [{ id: "a" }], {
            scope: "inbox",
            after: 0,
            through: after,
        }),
        tasks: (await database.log.read({ tables: [taskTwo], after: 0 })).changes.map((change) =>
            Change.after(change),
        ),
        boxes: await refusal(database.log.at(earlier).read(boxTwo).findMany({})),
    }).toEqual({
        refused: [0, before].map((sequence) => [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            `changes after '${sequence}' not found: they were compacted, so list the tables again`,
        ]),
        created: [],
        tasks: [task],
        boxes: [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            `changes after '${before}' not found: they were compacted, so list the tables again`,
        ],
    });

    // read a later change
    await database.transaction((transaction) =>
        transaction.insert(boxTwo).values({ id: "b", scope: "inbox", size: 3 }).execute(),
    );
    expect((await read(after)).changes.map((change) => Change.after(change))).toEqual([
        { id: "b", scope: "inbox", size: 3 },
    ]);
});

/** Labels of the current release, by the name of their task. */
const labelOne = defineTable(
    "label",
    {
        id: text("id").primaryKey(),
        taskId: text("task_id").notNull(),
        name: text("name").notNull(),
    },
    {},
    CURRENT_RELEASE,
);

/** Labels of the next release, their name required as a title. */
const labelTwo = defineTable(
    "label",
    {
        id: text("id").primaryKey(),
        taskId: text("task_id").notNull(),
        title: text("title").notNull(),
    },
    { convert: { 2: { title: Expression.column("name") } } },
    NEXT_RELEASE,
);

/** Labels without their name. */
const labelThree = defineTable(
    "label",
    { id: text("id").primaryKey(), taskId: text("task_id").notNull() },
    {},
    CURRENT_RELEASE,
);

/** Declare tasks whose deletion cascades into a table of labels. */
function labeledTask(label: Table, module: typeof CURRENT_RELEASE) {
    return defineTable(
        "labeled_task",
        { id: text("id").primaryKey() },
        { dependents: [{ from: () => label, key: "taskId", where: {}, onDelete: "cascade" }] },
        module,
    );
}

test("rebuild a converted table another one cascades into", async () => {
    // store two labeled tasks of the earlier release
    const earlier = labeledTask(labelOne, CURRENT_RELEASE);
    const later = labeledTask(labelTwo, NEXT_RELEASE);
    const database = await open([later, labelTwo]);
    await database.migrate([earlier, labelOne], { scope: TEST_SCOPE });
    await database.insert(earlier).values([{ id: "a" }, { id: "b" }]);
    await database.insert(labelOne).values([
        { id: "1", taskId: "a", name: "Urgent" },
        { id: "2", taskId: "b", name: "Later" },
    ]);

    // convert the labels, then delete a task
    await database.migrate([later, labelTwo], { scope: TEST_SCOPE });
    const converted = await database.select().from(labelTwo).orderBy(labelTwo.id);
    await database.delete(later).where(eq(later.id, "a"));

    // expect the labels converted, and those of the task gone
    expect([converted, await database.select().from(labelTwo)]).toEqual([
        [
            { id: "1", taskId: "a", title: "Urgent" },
            { id: "2", taskId: "b", title: "Later" },
        ],
        [{ id: "2", taskId: "b", title: "Later" }],
    ]);
});

test.each([
    { name: "converted", label: labelTwo, kept: { title: "Later" } },
    { name: "narrowed", label: labelThree, kept: {} },
])("rebuild a $name table that a package not declared cascades into", async ({ label, kept }) => {
    // store two tasks of another package with their labels
    const task = labeledTask(labelOne, ATTACHMENT_RELEASE);
    const database = await open([task, labelOne]);
    await database.migrate([task, labelOne], { scope: TEST_SCOPE });
    await database.insert(task).values([{ id: "a" }, { id: "b" }]);
    await database.insert(labelOne).values([
        { id: "1", taskId: "a", name: "Urgent" },
        { id: "2", taskId: "b", name: "Later" },
    ]);

    // migrate the labels alone, then delete a task
    await database.migrate([label], { scope: TEST_SCOPE });
    await database.delete(task).where(eq(task.id, "a"));

    // expect the labels of the other task alone
    const labels = await database.all(sql`SELECT * FROM ${sql.relation(table(label))}`);
    expect(labels).toEqual([{ id: "2", task_id: "b", ...kept }]);
});

test("convert JSON columns", async () => {
    // store a workload of the earlier release
    const database = await open([workloadTwo]);
    await database.migrate([workloadOne], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(workloadOne))} (id, scope, name, description) VALUES ('a', 'inbox', 'hooks', '{"entry":"."}')`,
            ),
    );
    const before = (await database.log.position()).sequence;

    // convert its description, then read the row and its logged change
    await database.migrate([workloadTwo], { scope: TEST_SCOPE });
    const rows = await database.select().from(workloadTwo);
    const changes = await database.log.read({ tables: [workloadTwo], after: before });

    // expect the object in the row and in the log, as the column reads it
    const converted = { kind: "hook", entry: "." };
    expect({
        rows,
        logged: changes.changes.map((change) => Change.after(change)?.description),
    }).toEqual({
        rows: [{ id: "a", scope: "inbox", name: "hooks", description: converted }],
        logged: [converted],
    });
});

test("fill nullable conversions with null", async () => {
    // store a task of the earlier release
    const database = await open([taskListed]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL)`,
            ),
    );

    // refuse filling a required text column with nulls, then fill a nullable one
    const refused = await refusal(database.migrate([taskRequiredList], { scope: TEST_SCOPE }));
    await database.migrate([taskListed], { scope: TEST_SCOPE });

    expect({
        refused,
        rows: await database.select().from(taskListed),
    }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot reach the desired state: table/${table(taskListed)}/column/list_id: convert list_id to a text: the conversion produces null`,
        ],
        rows: [{ id: "a", scope: "inbox", title: "Plan", urgent: 1, dueAt: null, listId: null }],
    });
});

test("drop columns without updates", async () => {
    const database = await open([taskDropped]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL)`,
            ),
    );

    // drop the flag with no row conversion, keeping the rows
    const plan = await database.migrate([taskDropped], { scope: TEST_SCOPE });
    expect({
        review: review(plan),
        rows: await database.select().from(taskDropped),
    }).toEqual({
        review: [
            TestDatabase.target() === "sqlite"
                ? `destructive replace table/${table(taskDropped)}: rebuild table: drop urgent`
                : `destructive delete table/${table(taskDropped)}/column/urgent: drop column urgent`,
        ],
        rows: [{ id: "a", scope: "inbox", title: "Plan", dueAt: null }],
    });
});

test("retain a removed column", async () => {
    const database = await open([taskDropped]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL)`,
            ),
    );

    // plan the new release without the flag
    const kept = await DatabaseHandle.plan(database, [stateOf([taskDropped])], DATABASE_MANAGER);
    await applyPlan(database, kept, DATABASE_MANAGER, TEST_SCOPE);

    // write a row without the flag
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskDropped))} (id, scope, title) VALUES ('b', 'inbox', 'Ship')`,
            ),
    );
    const flags = sql`SELECT id, CAST(urgent AS TEXT) AS urgent FROM ${sql.relation(table(taskDropped))} ORDER BY id`;

    // expect the flag nullable with its values
    expect({ kept: review(kept), flags: await database.all(flags) }).toEqual({
        kept: [
            TestDatabase.target() === "sqlite"
                ? `safe replace table/${table(taskDropped)}: rebuild table: change urgent`
                : `safe update table/${table(taskDropped)}/column/urgent: change column urgent`,
        ],
        flags: [
            { id: "a", urgent: "1" },
            { id: "b", urgent: null },
        ],
    });

    // drop it without the retained release
    const dropped = await database.plan(mergeStates([stateOf([taskDropped])]), DATABASE_MANAGER);
    expect(review(dropped)).toEqual([
        TestDatabase.target() === "sqlite"
            ? `destructive replace table/${table(taskDropped)}: rebuild table: drop urgent`
            : `destructive delete table/${table(taskDropped)}/column/urgent: drop column urgent`,
    ]);
});

test("name declaration fixes", async () => {
    const database = await open([taskOne]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskOne))} (id, scope, name, urgent) VALUES ('t', 's', 'Plan', 0)`,
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.run(sql`CREATE TABLE ${sql.relation(table(labelPlain))} (id TEXT)`),
    );

    // report the column no task row fills and the unmanaged table
    expect(
        await refusal(
            database.plan(
                {
                    declared: declareState([taskUnfilled, labelPlain], TestDatabase.target()),
                },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "PLAN_BLOCKED",
        "cannot reach the desired state: table/destack__db__task: declare a default for the required column owner, or assign it in a new edition's conversion; table/destack__db__label: table exists without applied state",
    ]);
});

/** Preferences whose mode takes three values. */
const preferenceOne = defineTable(
    "preference",
    {
        id: text("id").primaryKey(),
        mode: json("mode", schema.enum(["standard", "vim", "emacs"])),
    },
    {},
    CURRENT_RELEASE,
);

/** Preferences in the next release, whose mode also takes a fourth value. */
const preferenceWide = defineTable(
    "preference",
    {
        id: text("id").primaryKey(),
        mode: json("mode", schema.enum(["standard", "vim", "emacs", "helix"])),
    },
    {},
    NEXT_RELEASE,
);

/** Preferences in the next release, dropping the emacs mode without a conversion. */
const preferenceNarrow = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: json("mode", schema.enum(["standard", "vim"])) },
    {},
    NEXT_RELEASE,
);

/** Preferences in the next release, converting the emacs mode to the standard one. */
const preferenceConverted = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: json("mode", schema.enum(["standard", "vim"])) },
    {
        convert: {
            2: {
                mode: Expression.case(
                    Expression.scalar(Expression.column("mode"), "text"),
                    [{ when: "emacs", then: Expression.json("standard") }],
                    Expression.column("mode"),
                ),
            },
        },
    },
    NEXT_RELEASE,
);

test("widen freely and narrow by conversion", async () => {
    const database = await open([preferenceConverted]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('a', '"emacs"'), ('b', '"vim"')`,
    );

    // accept the widened mode, refuse a stored mode the narrowed one lacks and convert it
    const wide = await database.plan(
        {
            declared: declareState([preferenceWide], TestDatabase.target()),
        },
        DATABASE_MANAGER,
    );
    expect(review(wide)).toEqual([
        `safe update table/${table(preferenceWide)}/column/mode: wider values`,
    ]);
    expect(await refusal(database.migrate([preferenceNarrow], { scope: TEST_SCOPE }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `'${table(preferenceNarrow)}.mode' has a value its new schema rejects: '✖ Invalid option: expected one of "standard"|"vim"'`,
    ]);
    const converted = await database.migrate([preferenceConverted], { scope: TEST_SCOPE });
    expect(review(converted)).toEqual([
        `fallible convert table/${table(preferenceConverted)}: convert rows to edition 2`,
    ]);
    expect(
        await database.select().from(preferenceConverted).orderBy(preferenceConverted.id),
    ).toEqual([
        { id: "a", mode: "standard" },
        { id: "b", mode: "vim" },
    ]);
});

test("narrow a column whose rows fit", async () => {
    // store a mode the narrowed column has
    const database = await open([preferenceNarrow]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('b', '"vim"')`,
    );

    // check the rows instead of asking for a conversion
    const narrowed = await database.migrate([preferenceNarrow], { scope: TEST_SCOPE });
    expect(review(narrowed)).toEqual([
        `fallible convert table/${table(preferenceNarrow)}/column/mode: check the stored values`,
    ]);
    expect(await database.select().from(preferenceNarrow)).toEqual([{ id: "b", mode: "vim" }]);
});

/** Preferences in the next release, rewriting the conversion to edition 2. */
const preferenceRewritten = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: json("mode", schema.enum(["standard", "vim"])) },
    { convert: { 2: { mode: Expression.json("vim") } } },
    NEXT_RELEASE,
);

test("refuse changed applied conversions", async () => {
    // apply the conversion to edition 2, then plan a release rewriting it
    const database = await open([preferenceConverted]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.migrate([preferenceConverted], { scope: TEST_SCOPE });
    expect(
        await refusal(
            database.plan(
                { declared: declareState([preferenceRewritten], TestDatabase.target()) },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "PLAN_BLOCKED",
        `cannot reach the desired state: table/destack__db__preference: changes the conversion to edition 2 that release ${NEXT_VERSION} applied: add a new edition`,
    ]);
});

/** Layouts whose settings name a theme. */
const layoutOne = defineTable(
    "layout",
    {
        id: text("id").primaryKey(),
        settings: json("settings", schema.object({ theme: schema.string() })),
    },
    {},
    CURRENT_RELEASE,
);

/** Layouts in the next release, whose settings require a size the stored rows lack. */
const layoutSized = defineTable(
    "layout",
    {
        id: text("id").primaryKey(),
        settings: json(
            "settings",
            schema.object({ theme: schema.string(), size: schema.number() }),
        ),
    },
    {},
    NEXT_RELEASE,
);

test("refuse unconverted required keys", async () => {
    const database = await open([layoutSized]);
    await database.migrate([layoutOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(layoutOne))} (id, settings) VALUES ('a', '{"theme":"dark"}')`,
    );

    // refuse the key every stored row lacks, and read a row exactly as stored
    expect(await refusal(database.migrate([layoutSized], { scope: TEST_SCOPE }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `'${table(layoutSized)}.settings' has a value its new schema rejects: '✖ Invalid input: expected number, received undefined\n  → at size'`,
    ]);
    expect(await database.select().from(layoutOne)).toEqual([
        { id: "a", settings: { theme: "dark" } },
    ]);
});

/** Preferences in the next release, whose conversion writes a mode the column refuses. */
const preferenceMisconverted = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: json("mode", schema.enum(["standard", "vim"])) },
    {
        convert: {
            2: {
                mode: Expression.case(
                    Expression.scalar(Expression.column("mode"), "text"),
                    [{ when: "emacs", then: Expression.json("nano") }],
                    Expression.column("mode"),
                ),
            },
        },
    },
    NEXT_RELEASE,
);

test("refuse invalid conversions", async () => {
    const database = await open([preferenceMisconverted]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('a', '"emacs"')`,
    );

    // refuse the conversion loudly and roll it back
    expect(
        await refusal(database.migrate([preferenceMisconverted], { scope: TEST_SCOPE })),
    ).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `'${table(preferenceMisconverted)}.mode' has a value its new schema rejects: '✖ Invalid option: expected one of "standard"|"vim"'`,
    ]);
    expect(
        await database.execute(
            sql`SELECT mode FROM ${sql.relation(table(preferenceOne))}`,
            schema.object({ mode: schema.unknown() }),
        ),
    ).toEqual([{ mode: TestDatabase.target() === "sqlite" ? '"emacs"' : "emacs" }]);
});

/** Preferences in the next release, whose editor replaces mode, misconverting emacs from it. */
const preferenceReplaced = defineTable(
    "preference",
    { id: text("id").primaryKey(), editor: json("editor", schema.enum(["standard", "vim"])) },
    {
        convert: {
            2: {
                editor: Expression.case(
                    Expression.scalar(Expression.column("mode"), "text"),
                    [{ when: "emacs", then: Expression.json("nano") }],
                    Expression.column("mode"),
                ),
            },
        },
    },
    NEXT_RELEASE,
);

test("refuse invalid dropped conversions", async () => {
    const database = await open([preferenceReplaced]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('a', '"emacs"')`,
    );

    // refuse the conversion loudly, as the rebuild or the update writes it, and keep the dropped column
    expect(await refusal(database.migrate([preferenceReplaced], { scope: TEST_SCOPE }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `'${table(preferenceReplaced)}.editor' has a value its new schema rejects: '✖ Invalid option: expected one of "standard"|"vim"'`,
    ]);
    expect(
        await database.execute(
            sql`SELECT mode FROM ${sql.relation(table(preferenceOne))}`,
            schema.object({ mode: schema.unknown() }),
        ),
    ).toEqual([{ mode: TestDatabase.target() === "sqlite" ? '"emacs"' : "emacs" }]);
});

/** Preferences rebuilt within the first release, converting the emacs mode it drops. */
const preferenceRebuilt = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: json("mode", schema.enum(["standard", "vim"])) },
    {
        convert: {
            2: {
                mode: Expression.case(
                    Expression.scalar(Expression.column("mode"), "text"),
                    [{ when: "emacs", then: Expression.json("standard") }],
                    Expression.column("mode"),
                ),
            },
        },
    },
    CURRENT_RELEASE,
);

test("apply added conversions once", async () => {
    const database = await open([preferenceRebuilt]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('a', '"emacs"'), ('b', '"vim"')`,
    );

    // convert the rows the earlier build wrote, then find the database current
    const converted = await database.migrate([preferenceRebuilt], { scope: TEST_SCOPE });
    const again = await database.migrate([preferenceRebuilt], { scope: TEST_SCOPE });
    expect({ converted: review(converted), again: review(again) }).toEqual({
        converted: [
            `fallible convert table/${table(preferenceRebuilt)}: convert rows to edition 2`,
        ],
        again: [],
    });
    expect(await database.select().from(preferenceRebuilt).orderBy(preferenceRebuilt.id)).toEqual([
        { id: "a", mode: "standard" },
        { id: "b", mode: "vim" },
    ]);
});

/** Preferences in the next release, narrowing the mode and requiring a theme without a default. */
const preferenceStrict = defineTable(
    "preference",
    {
        id: text("id").primaryKey(),
        mode: json("mode", schema.enum(["standard", "vim"])),
        theme: text("theme").notNull(),
    },
    {},
    NEXT_RELEASE,
);

test("narrow empty tables only", async () => {
    // change an empty table freely
    const empty = await open([preferenceStrict]);
    await empty.migrate([preferenceOne], { scope: TEST_SCOPE });
    const changed = await empty.migrate([preferenceStrict], { scope: TEST_SCOPE });

    // refuse the same change over a row
    const filled = await open([preferenceStrict]);
    await filled.migrate([preferenceOne], { scope: TEST_SCOPE });
    await filled.run(
        sql`INSERT INTO ${sql.relation(table(preferenceOne))} (id, mode) VALUES ('a', '"emacs"')`,
    );
    const refused = await filled.migrate([preferenceStrict], { scope: TEST_SCOPE }).then(
        () => [],
        (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : error),
    );
    expect({ changed: review(changed), refused }).toEqual({
        changed: [
            TestDatabase.target() === "sqlite"
                ? `safe replace table/${table(preferenceStrict)}: rebuild table: add theme`
                : `safe create table/${table(preferenceStrict)}/column/theme: add column theme`,
        ],
        refused: [
            {
                target: `table/${table(preferenceStrict)}`,
                detail: "declare a default for the required column theme, or assign it in a new edition's conversion",
            },
        ],
    });
});

/** Tasks in the next release, requiring a priority its conversion derives from the urgent flag. */
const taskRequired = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        priority: text("priority").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: {
            2: {
                priority: Expression.case(
                    Expression.column("urgent"),
                    [{ when: 1, then: Expression.literal("high") }],
                    Expression.literal("normal"),
                ),
            },
        },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Tasks that require a weight, which their conversion fills with a whole number. */
const taskWeighed = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        urgent: integer("urgent").notNull(),
        weight: real("weight").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: { 2: { weight: Expression.literal(1) } },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    NEXT_RELEASE,
);

/** Issues whose level `warning` became `warn` in their second edition. */
const issueLevels = defineTable(
    "issue",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        level: text("level").notNull(),
    },
    {
        log: {},
        convert: {
            2: {
                level: Expression.case(
                    Expression.column("level"),
                    [{ when: "warning", then: Expression.literal("warn") }],
                    Expression.column("level"),
                ),
            },
        },
    },
    CURRENT_RELEASE,
);

test("convert between editions", async () => {
    // store a warning and an error at the first edition
    const first = TestDatabase.edition(issueLevels, 1);
    const database = await open([first]);
    await database.migrate([first], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(issueLevels))} (id, scope, level) VALUES ('a', 'inbox', 'warning'), ('b', 'inbox', 'error')`,
            ),
    );

    // convert the warning on migrating to the second edition, leaving the error
    const plan = await database.migrate([issueLevels], { scope: TEST_SCOPE });
    expect({
        steps: review(plan),
        rows: await database.select().from(issueLevels).orderBy(issueLevels.id),
    }).toEqual({
        steps: [`fallible convert table/${table(issueLevels)}: convert rows to edition 2`],
        rows: [
            { id: "a", scope: "inbox", level: "warn" },
            { id: "b", scope: "inbox", level: "error" },
        ],
    });
});

test("fill a real column with a whole number", async () => {
    // migrate a task to a release requiring a weight
    const database = await open([taskWeighed]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL)`,
            ),
    );
    await database.migrate([taskWeighed], { scope: TEST_SCOPE });

    expect(await database.select().from(taskWeighed)).toEqual([
        { id: "a", scope: "inbox", title: "Plan", urgent: 1, weight: 1, dueAt: null },
    ]);
});

/** Preferences whose second edition says whether vim's keys apply, for a mode alone. */
const preferenceKeys = defineTable(
    "preference",
    {
        id: text("id").primaryKey(),
        mode: text("mode"),
        isModal: boolean("is_modal"),
    },
    {
        convert: {
            2: {
                isModal: Expression.case(
                    Expression.column("mode"),
                    [
                        { when: "vim", then: Expression.literal(true) },
                        { when: "standard", then: Expression.literal(false) },
                    ],
                    Expression.literal(null),
                ),
            },
        },
    },
    NEXT_RELEASE,
);

/** Preferences before their second edition. */
const preferenceModes = defineTable(
    "preference",
    { id: text("id").primaryKey(), mode: text("mode") },
    {},
    CURRENT_RELEASE,
);

test("fill a boolean column by conversion", async () => {
    // store both modes and none
    const database = await open([preferenceKeys]);
    await database.migrate([preferenceModes], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(preferenceModes))} (id, mode) VALUES ('a', 'vim'), ('b', 'standard'), ('c', NULL)`,
    );
    await database.migrate([preferenceKeys], { scope: TEST_SCOPE });

    expect(await database.select().from(preferenceKeys).orderBy(preferenceKeys.id)).toEqual([
        { id: "a", mode: "vim", isModal: true },
        { id: "b", mode: "standard", isModal: false },
        { id: "c", mode: null, isModal: null },
    ]);
});

test("fill required columns by conversion", async () => {
    // migrate tasks with rows to a release requiring a priority its conversion derives
    const database = await open([taskRequired]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL), ('b', 'inbox', 'Ship', 0, 5)`,
            ),
    );
    const plan = await database.migrate([taskRequired], { scope: TEST_SCOPE });

    // fill each row, then refuse a row without a priority
    const refused = await database
        .transaction(
            async (transaction) =>
                await transaction.run(
                    sql`INSERT INTO ${sql.relation(table(taskRequired))} (id, scope, title, urgent) VALUES ('c', 'inbox', 'Rest', 0)`,
                ),
        )
        .then(
            () => "inserted",
            () => "refused",
        );
    expect({
        steps: review(plan),
        rows: await database.select().from(taskRequired).orderBy(taskRequired.id),
        refused,
    }).toEqual({
        steps:
            TestDatabase.target() === "sqlite"
                ? [
                      `safe create table/${table(taskRequired)}/column/priority: add column priority`,
                      `fallible convert table/${table(taskRequired)}: convert rows to edition 2`,
                      `safe replace table/${table(taskRequired)}: rebuild table: add priority`,
                  ]
                : [
                      `safe create table/${table(taskRequired)}/column/priority: add column priority`,
                      `fallible convert table/${table(taskRequired)}: convert rows to edition 2`,
                      `fallible update table/${table(taskRequired)}/column/priority: require column priority`,
                  ],
        rows: [
            { id: "a", scope: "inbox", title: "Plan", urgent: 1, priority: "high", dueAt: null },
            { id: "b", scope: "inbox", title: "Ship", urgent: 0, priority: "normal", dueAt: 5 },
        ],
        refused: "refused",
    });
});

/** Tasks in the next release, whose priority replaces urgent, converted from it. */
const taskReplaced = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        priority: text("priority").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: {
            2: {
                priority: Expression.case(
                    Expression.column("urgent"),
                    [{ when: 1, then: Expression.literal("high") }],
                    Expression.literal("normal"),
                ),
            },
        },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    CURRENT_RELEASE,
);

test("replace a column by conversion", async () => {
    // migrate tasks with rows to a release replacing urgent by the priority it converts to
    const database = await open([taskReplaced]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL), ('b', 'inbox', 'Ship', 0, 5)`,
            ),
    );
    await database.migrate([taskReplaced], { scope: TEST_SCOPE });

    // expect each row's priority from its urgent, and urgent gone
    expect(await database.select().from(taskReplaced).orderBy(taskReplaced.id)).toEqual([
        { id: "a", scope: "inbox", title: "Plan", priority: "high", dueAt: null },
        { id: "b", scope: "inbox", title: "Ship", priority: "normal", dueAt: 5 },
    ]);
});

/** Tasks two editions on, labeled from the priority the second edition derives. */
const taskLabeled = defineTable(
    "task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        priority: text("priority").notNull(),
        label: text("label").notNull(),
        dueAt: integer("due_at"),
    },
    {
        log: {},
        convert: {
            2: {
                priority: Expression.case(
                    Expression.column("urgent"),
                    [{ when: 1, then: Expression.literal("high") }],
                    Expression.literal("normal"),
                ),
            },
            3: {
                label: Expression.case(
                    Expression.column("priority"),
                    [{ when: "high", then: Expression.literal("Soon") }],
                    Expression.literal("Later"),
                ),
            },
        },
        constraints: (task) => [index("task_due").on(task.dueAt)],
    },
    CURRENT_RELEASE,
);

test("convert across two editions", async () => {
    // migrate tasks with rows two editions on, dropping urgent on the way
    const database = await open([taskLabeled]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskTwo))} (id, scope, title, urgent, due_at) VALUES ('a', 'inbox', 'Plan', 1, NULL), ('b', 'inbox', 'Ship', 0, 5)`,
            ),
    );
    await database.migrate([taskLabeled], { scope: TEST_SCOPE });

    // expect the priority from urgent, and the label from that priority
    expect(await database.select().from(taskLabeled).orderBy(taskLabeled.id)).toEqual([
        { id: "a", scope: "inbox", title: "Plan", priority: "high", label: "Soon", dueAt: null },
        { id: "b", scope: "inbox", title: "Ship", priority: "normal", label: "Later", dueAt: 5 },
    ]);
});

/** Leases keyed by their holder alone, as first released. */
const leaseOne = defineTable(
    "lease",
    {
        holder: text("holder").primaryKey(),
        until: integer("until").notNull(),
    },
    {},
    CURRENT_RELEASE,
);

/** Leases in the next release, keyed by holder and a new required owner its conversion fills. */
const leaseOwned = defineTable(
    "lease",
    {
        holder: text("holder").primaryKey(),
        owner: text("owner").primaryKey(),
        until: integer("until").notNull(),
    },
    { convert: { 2: { owner: Expression.literal("store") } } },
    NEXT_RELEASE,
);

test("fill required keys by conversion", async () => {
    // key existing leases by a new owner their conversion fills
    const database = await open([leaseOwned]);
    await database.migrate([leaseOne], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(leaseOne))} (holder, until) VALUES ('a', 1), ('b', 2)`,
    );
    await database.migrate([leaseOwned], { scope: TEST_SCOPE });

    // keep each lease under the store, and take a second owner of one holder
    await database.run(
        sql`INSERT INTO ${sql.relation(table(leaseOwned))} (holder, owner, until) VALUES ('a', 'client', 3)`,
    );
    expect(
        await database.select().from(leaseOwned).orderBy(leaseOwned.holder, leaseOwned.owner),
    ).toEqual([
        { holder: "a", owner: "client", until: 3 },
        { holder: "a", owner: "store", until: 1 },
        { holder: "b", owner: "store", until: 2 },
    ]);
});

/** Themes the next release adds. */
const themeTable = defineTable("theme", { id: text("id").primaryKey() }, {}, NEXT_RELEASE);

/** Folders the next release renames to directories. */
const directoryTable = defineTable(
    "directory",
    { id: text("id").primaryKey(), extra: text("extra") },
    { moved: { table: "folder" } },
    NEXT_RELEASE,
);

/** Preferences in the next release, adding a theme beside the mode. */
const preferenceThemed = defineTable(
    "preference",
    {
        id: text("id").primaryKey(),
        mode: json("mode", schema.enum(["standard", "vim", "emacs"])),
        theme: text("theme"),
    },
    {},
    NEXT_RELEASE,
);

test("roll back without contracting", async () => {
    // apply the next release adding a theme column and a theme table, then roll back to the first
    const database = await open([preferenceOne]);
    await database.migrate([preferenceThemed, themeTable], { scope: TEST_SCOPE });
    const rolledBack = await database.migrate([preferenceOne], { scope: TEST_SCOPE });

    // refuse rolling back across a renamed table, which would create it again empty
    const moved = await open([folderOne]);
    await moved.migrate([directoryTable], { scope: TEST_SCOPE });
    const renamed = await moved.migrate([folderOne], { scope: TEST_SCOPE }).then(
        () => [],
        (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : error),
    );

    // refuse rolling back across widened mode values the first release cannot read
    const widened = await open([preferenceOne]);
    await widened.migrate([preferenceWide], { scope: TEST_SCOPE });
    const refused = await widened.migrate([preferenceOne], { scope: TEST_SCOPE }).then(
        () => [],
        (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : error),
    );

    // retain the theme column and table, since dropping them would lose them on the next upgrade
    expect({ rolledBack: review(rolledBack), refused, renamed }).toEqual({
        rolledBack: [],
        refused: [
            {
                target: `table/${table(preferenceOne)}`,
                detail: `rollback to ${CURRENT_VERSION} cannot read the table as ${NEXT_RELEASE.package.version} applied it`,
            },
        ],
        renamed: [
            {
                target: `table/${table(folderOne)}`,
                detail: `rollback to ${CURRENT_VERSION} cannot read the table ${NEXT_RELEASE.package.version} renamed to ${table(directoryTable)}`,
            },
        ],
    });
});

test("write nothing at a second start", async () => {
    // migrate a table, then again with its stamp and without it
    const picture = defineTable("picture", { id: text("id").primaryKey(), file: blob("file") });
    const simulation = testSimulation();
    const database = await open([], simulation);
    const start = async () => {
        await simulation.sleep(1000);
        await database.migrate([picture], { scope: TEST_SCOPE });

        return {
            position: await database.log.position(),
            states: await database.all(sql`SELECT * FROM ${sql.relation(STATE)}`),
        };
    };
    const first = await start();
    const stamped = await start();
    await database.transaction((transaction) =>
        transaction.run(sql`DELETE FROM ${sql.relation(STAMP)}`),
    );
    const planned = await start();
    expect({ stamped, planned }).toEqual({ stamped: first, planned: first });
});

test("record blob columns on a rollback", async () => {
    // apply the next release under an engine that recorded no blob columns
    const [current, next] = [CURRENT_RELEASE, NEXT_RELEASE].map((each) =>
        defineTable("picture", { id: text("id").primaryKey(), file: blob("file") }, {}, each),
    );
    const database = await open([]);
    await database.migrate([present(next, "the next release")], { scope: TEST_SCOPE });
    await database.run(sql`UPDATE ${sql.relation(STATE)} SET blobs = NULL`);

    // roll back, and read what the state has then
    const rolledBack = await database.migrate([present(current, "the current release")], {
        scope: TEST_SCOPE,
    });
    const states = await readState(database);
    expect({
        steps: review(rolledBack),
        states: states.map(({ state }) => [state.package.version, state.blobs]),
    }).toEqual({
        steps: [],
        states: [[NEXT_RELEASE.package.version, { file: {} }]],
    });
});

test("write states an earlier engine reads", async () => {
    // create the state table as release 2026.12.213 did, then apply a table with a blob column
    const database = await open([]);
    await database.migrate([folderOne], { scope: TEST_SCOPE });
    await database.run(sql`ALTER TABLE ${sql.relation(STATE)} DROP COLUMN blobs`);
    await database.run(sql`DELETE FROM ${sql.relation(STAMP)}`);
    const picture = defineTable(
        "picture",
        { id: text("id").primaryKey(), file: blob("file") },
        { log: {} },
        CURRENT_RELEASE,
    );
    await database.migrate([folderOne, picture], { scope: TEST_SCOPE });

    // read the rows, each state by the fields that release knows, refusing any other
    const rows = await database.execute(
        sql`SELECT "table", state, blobs FROM ${sql.relation(STATE)} ORDER BY "table"`,
        schema.object({
            table: schema.string(),
            state: schema.string(),
            blobs: schema.string().nullable(),
        }),
    );
    const fields = Object.fromEntries(EARLIER_FIELDS.map((name) => [name, schema.unknown()]));
    const Earlier = schema.object(fields).partial();
    expect(
        rows.map((row) => ({
            table: row.table,
            unread: Earlier.safeParse(JSON.parse(row.state)).error?.issues ?? [],
            blobs: row.blobs,
        })),
    ).toEqual([
        { table: folderOne[TABLE].sqlName, unread: [], blobs: "{}" },
        { table: picture[TABLE].sqlName, unread: [], blobs: '{"file":{}}' },
    ]);
});

test("delete stamps with a changed state", async () => {
    // declare a table twice, its state alone telling the declarations apart
    const current = { package: import.meta.destack.package };
    const [kept, cascading] = [blob("file"), blob("file", { onDelete: "cascade" })].map((file) =>
        defineTable("picture", { id: text("id").primaryKey(), file }, {}, current),
    );
    const database = await open([]);
    const migrate = async (declared: Table | undefined) => {
        const plan = await database.migrate([present(declared, "the table")], {
            scope: TEST_SCOPE,
        });
        const [applied] = await readState(database);

        return { steps: review(plan), blobs: present(applied, "the applied state").state.blobs };
    };

    // go back and forth, which writes the state each time
    const states: Awaited<ReturnType<typeof migrate>>[] = [];
    for (const each of [kept, cascading, kept, cascading]) {
        states.push(await migrate(each));
    }
    expect(states).toEqual([
        {
            steps: ["safe create table/destack__db__picture: create table"],
            blobs: { file: {} },
        },
        { steps: [], blobs: { file: { onDelete: "cascade" } } },
        { steps: [], blobs: { file: {} } },
        { steps: [], blobs: { file: { onDelete: "cascade" } } },
    ]);
});

test("rename tables with state", async () => {
    // rename folders to directories, then add themes, which plans again
    const renamed = await open([folderOne]);
    await renamed.migrate([directoryTable], { scope: TEST_SCOPE });
    const added = await renamed.migrate([directoryTable, themeTable], { scope: TEST_SCOPE });

    // leave the folders' state behind after the rename, as earlier releases did, then add themes
    const left = await open([folderOne]);
    await left.migrate([folderOne], { scope: TEST_SCOPE });
    const [folder] = await left.execute(
        sql`SELECT state FROM ${sql.relation(STATE)}`,
        schema.object({ state: schema.string() }),
    );
    await left.migrate([directoryTable], { scope: TEST_SCOPE });
    await left.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(STATE)} ("table", manager, package_id, is_replicated, applied_at, state)
                    VALUES (${table(folderOne)}, ${DATABASE_MANAGER}, ${folderOne[TABLE].package.id}, 0, 0, ${present(folder, "the folders' state").state})`,
            ),
    );
    const healed = await left.migrate([directoryTable, themeTable], { scope: TEST_SCOPE });

    // create the themes alone after a rename, and forget the leftover state without dropping a table
    expect({
        added: review(added),
        healed: review(healed),
        states: [await appliedTables(renamed), await appliedTables(left)],
    }).toEqual({
        added: [`safe create table/${table(themeTable)}: create table`],
        healed: [
            `safe delete table/${table(folderOne)}: forget renamed table`,
            `safe create table/${table(themeTable)}: create table`,
        ],
        states: [
            [table(directoryTable), table(themeTable)].toSorted(),
            [table(directoryTable), table(themeTable)].toSorted(),
        ],
    });
});

test("build global indexes", async () => {
    // store two members before their table declares a global index
    const database = await open([memberOne, outbox]);
    await database.migrate([memberOne, outbox], { scope: TEST_SCOPE });
    await database.transaction((transaction) =>
        transaction
            .insert(memberOne)
            .values([
                { id: "member-1", scope: "team-1", handle: "ada" },
                { id: "member-2", scope: "team-2", handle: "grace" },
            ])
            .execute(),
    );

    // queue both rows once the index is declared, and again once its declaration changes or it goes
    const queued = async (members: Table) => {
        const plan = await database.migrate([members, outbox], { scope: TEST_SCOPE });
        const rows = await database.select().from(outbox).orderBy(outbox.objectId);
        await database.transaction((transaction) => transaction.delete(outbox).execute());

        return { steps: review(plan), rows };
    };
    const built = await queued(memberTwo);
    const unchanged = await queued(memberTwo);
    const rebuilt = await queued(memberThree);
    const dropped = await queued(memberOne);
    const step = `safe update table/${table(memberOne)}/globalIndexes: queue the rows for member/handle`;
    const rows = [
        {
            requestId: "index:member/handle",
            objectId: "member-1",
            objectScope: "team-1",
            owner: "team-1",
            index: "member/handle",
            expiresAt: 0,
        },
        {
            requestId: "index:member/handle",
            objectId: "member-2",
            objectScope: "team-2",
            owner: "team-2",
            index: "member/handle",
            expiresAt: 0,
        },
    ];
    expect({ built, unchanged, rebuilt, dropped }).toEqual({
        built: { steps: [step], rows },
        unchanged: { steps: [], rows: [] },
        rebuilt: { steps: [step], rows },
        dropped: { steps: [step], rows },
    });
});

/** Declare the state of a database of some tables in the project's database. */
function stateOf(tables: readonly Table[]) {
    return defineDatabase({ name: "main", tables }).state().tables[TestDatabase.target()];
}

/** Read a table's SQL name. */
function table(declaration: Table): string {
    return declaration[TABLE].sqlName;
}

/** Read a declared index's SQL name. */
function indexName(declaration: Table, name: string): string {
    return qualify(declaration[TABLE].package, name);
}

test("rebuild referenced tables", async () => {
    const database = await open([folderOne, document]);
    await database.migrate([folderOne, document], { scope: TEST_SCOPE });
    await database.run(
        sql`INSERT INTO ${sql.relation(table(folderOne))} (id, extra) VALUES ('f', 'x')`,
    );
    await database.run(
        sql`INSERT INTO ${sql.relation(table(document))} (id, folder_id) VALUES ('d', 'f')`,
    );

    // rebuild the documents with the folders they reference in SQLite, which enforces their foreign key
    const plan = await database.plan(
        { declared: declareState([document, folderTwo], TestDatabase.target()) },
        DATABASE_MANAGER,
    );
    const [folders, documents] = [table(folderTwo), table(document)];
    const written = plan.steps.flatMap((step) =>
        step.statements.map((statement) => {
            const [, verb, name] =
                /^(CREATE TABLE|INSERT INTO|DROP TABLE|ALTER TABLE) "([^"]+)"/u.exec(statement) ??
                [];

            return `${verb} ${name}`;
        }),
    );
    expect({ steps: review(plan), written }).toEqual(
        TestDatabase.target() === "sqlite"
            ? {
                  steps: [
                      `safe replace table/${documents}: rebuild table: it references a rebuilt table`,
                      `destructive replace table/${folders}: rebuild table: drop extra`,
                  ],
                  written: [
                      `CREATE TABLE ${documents}__rebuild`,
                      `CREATE TABLE ${folders}__rebuild`,
                      `INSERT INTO ${documents}__rebuild`,
                      `INSERT INTO ${folders}__rebuild`,
                      `DROP TABLE ${documents}`,
                      `DROP TABLE ${folders}`,
                      `ALTER TABLE ${documents}__rebuild`,
                      `ALTER TABLE ${folders}__rebuild`,
                  ],
              }
            : {
                  steps: [`destructive delete table/${folders}/column/extra: drop column extra`],
                  written: [`ALTER TABLE ${folders}`],
              },
    );

    // drop the referenced column and leave the reference valid
    await database.migrate([document, folderTwo], { scope: TEST_SCOPE });
    expect(
        await database.all(sql`SELECT id, folder_id FROM ${sql.relation(table(document))}`),
    ).toEqual([{ id: "d", folder_id: "f" }]);
    expect(await database.all(sql`SELECT id FROM ${sql.relation(table(folderTwo))}`)).toEqual([
        { id: "f" },
    ]);
});

test("rebuild two tables", async () => {
    // store a folder and a task as first released
    const database = await open([folderOne, taskOne]);
    await database.migrate([folderOne, taskOne], { scope: TEST_SCOPE });
    const [folders, tasks] = [table(folderOne), table(taskOne)];
    await database.run(sql`INSERT INTO ${sql.relation(folders)} (id, extra) VALUES ('f', 'x')`);
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(tasks)} (id, scope, name, urgent, note) VALUES ('a', 'inbox', 'Plan', 1, 'old')`,
            ),
    );

    // drop the folders' column and rename the tasks' name, keeping each one's rows
    await database.migrate([folderTwo, taskTwo], { scope: TEST_SCOPE });
    expect({
        folders: await database.all(sql`SELECT id FROM ${sql.relation(folders)}`),
        tasks: await database.all(sql`SELECT id, title, due_at FROM ${sql.relation(tasks)}`),
    }).toEqual({
        folders: [{ id: "f" }],
        tasks: [{ id: "a", title: "Plan", due_at: null }],
    });
});

test("rebuild foreign tables", async () => {
    // apply the folders and documents as one manager, and the documents' attachments as another
    const first = [folderOne, document, attachment];
    const database = await open(first);
    const documented = {
        manager: "documents",
        packages: [document[TABLE].package.id],
        scope: TEST_SCOPE,
    };
    const attached = {
        manager: "attachments",
        packages: [attachment[TABLE].package.id],
        scope: TEST_SCOPE,
    };
    await database.migrate(first, documented);
    await database.migrate(first, attached);
    const [folders, documents, attachments] = [
        table(folderOne),
        table(document),
        table(attachment),
    ];
    await database.run(sql`INSERT INTO ${sql.relation(folders)} (id, extra) VALUES ('f', 'x')`);
    await database.run(
        sql`INSERT INTO ${sql.relation(documents)} (id, folder_id) VALUES ('d', 'f')`,
    );
    await database.run(
        sql`INSERT INTO ${sql.relation(attachments)} (id, document_id) VALUES ('a', 'd')`,
    );

    // drop the folders' column as the documents' manager, which SQLite rebuilds the attachments for
    const second = [folderTwo, document, attachment];
    const rebuilt = await database.migrate(second, documented);
    expect({
        steps: review(rebuilt),
        attachments: await database.all(
            sql`SELECT id, document_id FROM ${sql.relation(attachments)}`,
        ),
        unapplied: await database.unapplied(second),
    }).toEqual({
        steps:
            TestDatabase.target() === "sqlite"
                ? [
                      `destructive replace table/${folders}: rebuild table: drop extra`,
                      `safe replace table/${documents}: rebuild table: it references a rebuilt table`,
                      `safe replace table/${attachments}: rebuild table: it references a rebuilt table`,
                  ]
                : [`destructive delete table/${folders}/column/extra: drop column extra`],
        attachments: [{ id: "a", document_id: "d" }],
        unapplied: [],
    });
});

test("report failing statements", async () => {
    const database = await open([labelPlain]);
    await database.migrate([labelPlain], { scope: TEST_SCOPE });
    const name = sql.relation(table(labelPlain));
    await database.run(sql`INSERT INTO ${name} (id, code) VALUES ('a', 'x'), ('b', 'x')`);

    // fail at the statement making duplicate codes unique, and leave the state unchanged
    const labels = table(labelUnique);
    const statement =
        TestDatabase.target() === "sqlite"
            ? `INSERT INTO "${labels}__rebuild" ("id", "code") SELECT "id", "code" FROM "${labels}"`
            : `ALTER TABLE "${labels}" ADD CONSTRAINT "${labels}_code_unique" UNIQUE ("code")`;
    expect(await refusal(database.migrate([labelUnique], { scope: TEST_SCOPE }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `migration of 'database' failed at '${statement}': a record with the same unique key already exists`,
    ]);
    expect(await database.all(sql`SELECT id FROM ${name} ORDER BY id`)).toEqual([
        { id: "a" },
        { id: "b" },
    ]);
});

test("enforce new unique columns", async () => {
    const database = await open([labelPlain]);
    await database.migrate([labelPlain], { scope: TEST_SCOPE });

    // add the unique constraint
    const plan = await database.plan(
        {
            declared: declareState([labelUnique], TestDatabase.target()),
        },
        DATABASE_MANAGER,
    );
    expect(review(plan)).toEqual(
        TestDatabase.target() === "sqlite"
            ? [`fallible replace table/${table(labelUnique)}: rebuild table: constraints`]
            : [
                  `fallible create table/${table(labelUnique)}/constraint/${table(labelUnique)}_code_unique: add constraint ${table(labelUnique)}_code_unique`,
              ],
    );
    await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);

    // plan nothing more
    expect(
        review(
            await database.plan(
                { declared: declareState([labelUnique], TestDatabase.target()) },
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual([]);
    const name = sql.relation(table(labelUnique));
    await database.run(
        sql`INSERT INTO ${name} (id, code) VALUES ('a', 'x'), ('b', 'x') ON CONFLICT DO NOTHING`,
    );
    expect(await database.all(sql`SELECT id, code FROM ${name}`)).toEqual([{ id: "a", code: "x" }]);
});

test("plan shared declarations", async () => {
    const database = await open([taskOne]);

    // create a shared table once
    const plan = await database.plan(
        mergeStates([stateOf([taskOne]), stateOf([taskOne])]),
        DATABASE_MANAGER,
    );
    expect(review(plan)).toEqual([`safe create table/${table(taskOne)}: create table`]);
    await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);

    // refuse conflicting column types
    expect(
        await refusal(
            database.plan(mergeStates([stateOf([taskOne]), stateOf([taskText])]), DATABASE_MANAGER),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "PLAN_BLOCKED",
        `cannot reach the desired state: table/${table(taskOne)}: releases disagree on column urgent`,
    ]);
});

test("expand bridge and contract", async () => {
    const database = await open([taskOne]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${sql.relation(table(taskOne))} (id, scope, name, urgent, note) VALUES ('a', 'inbox', 'Plan', 1, 'old')`,
            ),
    );

    // expand the table for both releases and bridge the renamed column
    const expand = await database.plan(
        mergeStates([stateOf([taskOne]), stateOf([taskTwo])]),
        DATABASE_MANAGER,
    );
    expect(review(expand)).toEqual(
        TestDatabase.target() === "sqlite"
            ? [
                  `safe replace table/${table(taskTwo)}: rebuild table: add title, add due_at, change name`,
                  `fallible convert table/${table(taskTwo)}/column/title: copy name into title`,
              ]
            : [
                  `safe create table/${table(taskTwo)}/column/title: add column title`,
                  `safe create table/${table(taskTwo)}/column/due_at: add column due_at`,
                  `safe update table/${table(taskTwo)}/column/name: change column name`,
                  `safe create table/${table(taskTwo)}/index/${indexName(taskTwo, "task_due")}: create index ${indexName(taskTwo, "task_due")}`,
                  `fallible convert table/${table(taskTwo)}/column/title: copy name into title`,
              ],
    );
    expect(
        review(
            await database.plan(
                mergeStates([stateOf([taskTwo]), stateOf([taskOne])]),
                DATABASE_MANAGER,
            ),
        ),
    ).toEqual(review(expand));
    await applyPlan(database, expand, DATABASE_MANAGER, TEST_SCOPE);

    // connect both releases
    expect(await release([taskOne]).check(database)).toEqual([]);
    expect(await release([taskTwo]).check(database)).toEqual([]);

    // make both names equal
    const name = sql.relation(table(taskOne));
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${name} (id, scope, name, urgent) VALUES ('b', 'inbox', 'Old', 0)`,
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${name} (id, scope, title, urgent) VALUES ('c', 'inbox', 'New', 0)`,
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.run(sql`UPDATE ${name} SET title = 'Plan again' WHERE id = 'a'`),
    );
    expect(await database.all(sql`SELECT id, name, title FROM ${name} ORDER BY id`)).toEqual([
        { id: "a", name: "Plan again", title: "Plan again" },
        { id: "b", name: "Old", title: "Old" },
        { id: "c", name: "New", title: "New" },
    ]);

    // drop the old release's columns
    const contract = await database.plan(mergeStates([stateOf([taskTwo])]), DATABASE_MANAGER);
    expect(review(contract)).toEqual(
        TestDatabase.target() === "sqlite"
            ? [
                  `destructive replace table/${table(taskTwo)}: rebuild table: drop name, drop note, change title`,
              ]
            : [
                  `fallible update table/${table(taskTwo)}/column/title: change column title`,
                  `destructive delete table/${table(taskTwo)}/column/name: drop column name`,
                  `destructive delete table/${table(taskTwo)}/column/note: drop column note`,
              ],
    );
    await applyPlan(database, contract, DATABASE_MANAGER, TEST_SCOPE);
    expect(await release([taskOne]).check(database)).toEqual([table(taskOne)]);
    expect(await release([taskTwo]).check(database)).toEqual([]);
    expect(await database.all(sql`SELECT id, title FROM ${name} ORDER BY id`)).toEqual([
        { id: "a", title: "Plan again" },
        { id: "b", title: "Old" },
        { id: "c", title: "New" },
    ]);
});

test("retain renamed columns of ended releases", async () => {
    // apply both releases, whose rows have the old and the new name
    const database = await open([taskOne]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    const both = mergeStates([stateOf([taskOne]), stateOf([taskTwo])]);
    const expand = await database.plan(both, DATABASE_MANAGER);
    await applyPlan(database, expand, DATABASE_MANAGER, TEST_SCOPE);
    const name = sql.relation(table(taskTwo));
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${name} (id, scope, title, urgent) VALUES ('a', 'inbox', 'Plan', 0)`,
            ),
    );

    // set the database up for the later release alone, twice
    const later = { ...mergeStates([stateOf([taskTwo])]), isRetaining: true };
    const risks = [];
    for (let count = 0; count < 2; count += 1) {
        const plan = await database.plan(later, DATABASE_MANAGER);
        risks.push(plan.steps.map(({ risk, detail }) => `${risk} ${detail}`));
        await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);
    }

    // expect no deletion, and a write of the later release under both names
    await database.transaction(
        async (transaction) =>
            await transaction.run(sql`UPDATE ${name} SET title = 'Plan again' WHERE id = 'a'`),
    );
    expect({ risks, rows: await database.all(sql`SELECT name, title FROM ${name}`) }).toEqual({
        risks: [
            [
                TestDatabase.target() === "sqlite"
                    ? "fallible rebuild table: change title"
                    : "fallible change column title",
            ],
            [],
        ],
        rows: [{ name: "Plan again", title: "Plan again" }],
    });
});

/** Declare tasks of the next release with some further columns and renames. */
function taskNext(columns: Record<string, ReturnType<typeof text>>, moved: Record<string, string>) {
    return defineTable(
        "task",
        { id: text("id").primaryKey(), scope: text("scope").notNull(), ...columns },
        { log: {}, moved: { columns: moved } },
        NEXT_RELEASE,
    );
}

test.for([
    ["renames", taskNext({ heading: text("heading") }, { heading: "title" }), "heading"],
    ["removes", taskNext({}, {}), undefined],
] as const)("retain columns a later release %s", async ([, next, renamed]) => {
    // rename the name to a title, then end the first release
    const database = await open([taskOne]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    const name = sql.relation(table(taskOne));
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`INSERT INTO ${name} (id, scope, name, urgent) VALUES ('a', 'inbox', 'Plan', 0)`,
            ),
    );

    // deploy each release beside the one before it, then alone
    const risks = [];
    for (const releases of [[taskOne, taskTwo], [taskTwo], [taskTwo, next], [next]]) {
        const states = mergeStates(releases.map((declared) => stateOf([declared])));
        const plan = await database.plan({ ...states, isRetaining: true }, DATABASE_MANAGER);
        risks.push(...plan.steps.map((step) => step.risk));
        await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);
    }

    // expect the value under every name and no deletion
    const [row] = await database.all(sql`SELECT * FROM ${name}`);
    expect({
        isDeleting: risks.includes("destructive"),
        name: row?.["name"],
        title: row?.["title"],
        renamed: renamed === undefined ? undefined : row?.[renamed],
    }).toEqual({
        isDeleting: false,
        name: "Plan",
        title: "Plan",
        renamed: renamed === undefined ? undefined : "Plan",
    });
});

test("list unapplied tables", async () => {
    const database = await open([taskOne]);
    const declared = defineDatabase({
        name: "main",
        tables: [taskOne],
    });

    // report the missing table until applied
    expect(await declared.check(database)).toEqual([table(taskOne)]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    expect(await declared.check(database)).toEqual([]);
});

test("add local foreign keys", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // describe documents with and without their folders in the same database
    const keys = (tables: readonly Table[]) =>
        declareState(tables, TestDatabase.target())
            .filter((state) => state.table.name === document[TABLE].sqlName)
            .flatMap((state) => state.table.constraints)
            .filter((constraint) => constraint.kind === "foreignKey")
            .map((constraint) => [constraint.kind, constraint.columns, constraint.table]);

    // migrate a database with documents but without their folders
    const storage = await TestDatabase.create(
        defineDatabase({ name: "documents", tables: [document] }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await storage.database.transaction((transaction) =>
        transaction.insert(document).values({ id: "d1", folderId: "elsewhere" }).execute(),
    );

    expect([keys([folderTwo, document]), keys([document])]).toEqual([
        [["foreignKey", ["folder_id"], folderTwo[TABLE].sqlName]],
        [],
    ]);
});

test("omit sensitive replica columns", () => {
    // declare a required secret beside a required name
    const credential = defineTable(
        "credential",
        {
            id: text("id").primaryKey(),
            name: text("name").notNull(),
            secret: text("secret").notNull().sensitive(),
        },
        {},
        CURRENT_RELEASE,
    );
    const nullable = (isReplica: boolean) =>
        declareState([credential], TestDatabase.target(), { isReplica }).flatMap((state) =>
            state.table.columns.map((column) => [column.name, column.nullable]),
        );

    // require the secret where it is stored, and make it optional in a replica
    expect([nullable(false), nullable(true)]).toEqual([
        [
            ["id", false],
            ["name", false],
            ["secret", false],
        ],
        [
            ["id", false],
            ["name", false],
            ["secret", true],
        ],
    ]);
});

test("key replicated tables by home", () => {
    // declare a list whose items reference it, both replicated by a reader
    const list = defineTable(
        "list",
        { id: text("id").primaryKey(), name: text("name").notNull() },
        { constraints: (columns) => [uniqueIndex("list_name").on(columns.name)] },
        CURRENT_RELEASE,
    );
    const item = defineTable(
        "item",
        {
            id: text("id").primaryKey(),
            listId: text("list_id")
                .notNull()
                .references(() => list.id, { onDelete: "cascade" }),
        },
        {},
        CURRENT_RELEASE,
    );
    const shape = (replicated: readonly string[]) =>
        declareState([list, item], TestDatabase.target(), { replicated: new Set(replicated) }).map(
            (state) => [
                state.table.name,
                state.table.constraints.map((constraint) => constraint.kind),
                state.table.indexes.map((described) => [
                    described.name,
                    described.unique,
                    described.where,
                ]),
            ],
        );

    // add the declarer's keys, and keep a replicated table's unique and required among the rows its home wrote
    const [lists, items] = [list[TABLE].sqlName, item[TABLE].sqlName];
    const checks = TestDatabase.target() === "sqlite" ? ["check"] : [];
    expect([shape([]), shape([lists])]).toEqual([
        [
            [lists, ["primaryKey", ...checks], [[`${lists}_name`, true, undefined]]],
            [items, ["primaryKey", "foreignKey", ...checks], []],
        ],
        [
            [
                lists,
                ["primaryKey", ...checks, "check"],
                [[`${lists}_name`, true, `"is_replica" = 0`]],
            ],
            [items, ["primaryKey", ...checks], []],
        ],
    ]);
});

test("refuse unreadable applied states", async () => {
    // apply the tasks, then store their state with columns no release reads
    const database = await open([taskOne]);
    await database.migrate([taskOne], { scope: TEST_SCOPE });
    const [stored] = await database.execute(
        sql`SELECT state FROM ${sql.relation(STATE)}`,
        schema.object({ state: schema.string() }),
    );
    const state = schema
        .looseObject({ table: schema.looseObject({}) })
        .parse(JSON.parse(present(stored, "the stored state").state));
    const old = { ...state, table: { ...state.table, columns: "restrict" } };
    await database.transaction(
        async (transaction) =>
            await transaction.run(
                sql`UPDATE ${sql.relation(STATE)} SET state = ${JSON.stringify(old)}`,
            ),
    );

    // read the server's database and schema the state lives in
    const [server] =
        TestDatabase.target() === "sqlite"
            ? [{ name: "sqlite in memory" }]
            : await database.execute(
                  sql`SELECT current_database() || '.' || ${present(database.state.schema, "the database's schema")} AS name`,
                  schema.object({ name: schema.string() }),
              );

    // report the table and the database
    expect(await refusal(database.unapplied([taskOne]))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "MIGRATION_BROKEN",
        `the applied state of table '${table(taskOne)}' in database '${present(server, "the database").name}' has an unknown format: ✖ Invalid input: expected array, received string\n  → at table.columns`,
    ]);
});

test("describe one package's tables", async () => {
    // describe the attachments placed beside the documents they reference
    const tables = [folderTwo, document, attachment];
    const owner = attachment[TABLE].package.id;
    const whole = declareState(tables, TestDatabase.target());
    expect(declareState(tables, TestDatabase.target(), { packages: [owner] })).toEqual(
        whole.filter((state) => state.package.id === owner),
    );
});

/** Installs of stacks with their arguments, the home's beside replicas of other homes'. */
const install = defineTable(
    "replicated_install",
    {
        /** The install's identifier. */
        id: text("id").primaryKey(),
        /** The space storing the install. */
        scope: text("scope").notNull(),
        /** The exported stack, absent for an application. */
        export: text("export"),
        /** The stack's arguments, which a replica receives masked. */
        parameters: text("parameters"),
    },
    {
        log: {},
        constraints: () => [
            check("replicated_install_stack", {
                OR: [
                    { export: { isNotNull: true }, parameters: { isNotNull: true } },
                    { export: { isNull: true }, parameters: { isNull: true } },
                ],
            }),
        ],
    },
);

/** Tags pointing at versions, the home's beside replicas of other homes'. */
const tag = defineTable(
    "replicated_tag",
    {
        /** The tag's identifier. */
        id: text("id").primaryKey(),
        /** The space storing the tag. */
        scope: text("scope").notNull(),
        /** The package with the tag. */
        parentId: text("parent_id").notNull(),
        /** The tag's name. */
        name: text("name").notNull(),
        /** The version the tag points at. */
        version: text("version").notNull(),
    },
    { log: {}, constraints: (row) => [unique("replicated_tag_name").on(row.parentId, row.name)] },
);

/** Packages, which only the home stores. */
const parcel = defineTable("replicated_package", {
    /** The package's identifier. */
    id: text("id").primaryKey(),
});

/** Releases of packages, the home's beside replicas of other homes'. */
const releaseTable = defineTable(
    "replicated_release",
    {
        /** The release's identifier. */
        id: text("id").primaryKey(),
        /** The space storing the release. */
        scope: text("scope").notNull(),
        /** The released package, whose deletion deletes the home's releases. */
        parentId: text("parent_id")
            .notNull()
            .references(() => parcel.id, { onDelete: "cascade" }),
        /** The released version. */
        version: text("version").notNull(),
    },
    { log: {} },
);

/** Pins of releases' packages, the home's beside replicas of other homes'. */
const pin = defineTable(
    "replicated_pin",
    {
        /** The pin's identifier. */
        id: text("id").primaryKey(),
        /** The space storing the pin. */
        scope: text("scope").notNull(),
        /** The pinned package, which the home's pins keep from deletion. */
        packageId: text("package_id")
            .notNull()
            .references(() => parcel.id),
    },
    { log: {} },
);

test("constrain home rows only", async () => {
    // store packages here, and replicate releases and pins that reference them
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            tables: [parcel],
            replicated: [releaseTable, pin, install],
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const write = (run: (transaction: DatabaseConnection) => PromiseLike<unknown>) =>
        database.transaction(async (transaction) => {
            await run(transaction);
        });

    // release two packages here, pin one, and copy another home's release and pin of both
    await write((transaction) =>
        transaction.insert(parcel).values([{ id: "notes" }, { id: "tasks" }]),
    );
    await write((transaction) =>
        transaction
            .insert(releaseTable)
            .values([{ id: "r1", scope: "home", parentId: "notes", version: "1.0.0" }]),
    );
    await write((transaction) =>
        transaction.insert(pin).values([{ id: "p1", scope: "home", packageId: "tasks" }]),
    );
    await write((transaction) =>
        transaction.log.asReplica(async () => {
            await transaction.upsert(releaseTable, [
                { id: "u1", scope: "other", parentId: "notes", version: "9.0.0" },
            ]);
            await transaction.upsert(pin, [{ id: "u2", scope: "other", packageId: "notes" }]);
        }),
    );

    // refuse a home release without a version, and copy a replica's without one
    const releases = sql.relation(releaseTable[TABLE].sqlName);
    const missing = await refusal(() =>
        write((transaction) =>
            transaction.run(
                sql`INSERT INTO ${releases} (id, scope, parent_id) VALUES ('r2', 'home', 'notes')`,
            ),
        ),
    );
    await write((transaction) =>
        transaction.log.asReplica(() =>
            transaction.run(
                sql`INSERT INTO ${releases} (id, scope, parent_id, is_replica) VALUES ('u3', 'other', 'tasks', 1)`,
            ),
        ),
    );

    // refuse a home install of a stack without its arguments, and copy a replica's, whose arguments its home masks
    const unchecked = await refusal(() =>
        write((transaction) =>
            transaction.insert(install).values([{ id: "i1", scope: "home", export: "./stack" }]),
        ),
    );
    await write((transaction) =>
        transaction.log.asReplica(() =>
            transaction.upsert(install, [{ id: "i2", scope: "other", export: "./stack" }]),
        ),
    );

    // delete the released package, and refuse deleting the pinned one
    await write((transaction) => transaction.delete(parcel).where(eq(parcel.id, "notes")));
    const pinned = await refusal(() =>
        write((transaction) => transaction.delete(parcel).where(eq(parcel.id, "tasks"))),
    );

    // expect the home's release of the deleted package gone, and every replica kept
    const stored = await database
        .select({ id: releaseTable.id })
        .from(releaseTable)
        .orderBy(asc(releaseTable.id));
    const pins = await database.select({ id: pin.id }).from(pin).orderBy(asc(pin.id));
    const installs = await database.select({ id: install.id }).from(install);
    expect({ missing, unchecked, pinned, stored, pins, installs }).toEqual({
        missing: [
            "BAD_REQUEST",
            "RECORD_INVALID",
            "record is invalid: fails check 'destack__db__replicated_release_version_home'",
        ],
        unchecked: [
            "BAD_REQUEST",
            "RECORD_INVALID",
            "record is invalid: fails check 'replicated_install_stack'",
        ],
        pinned: [
            "PRECONDITION_FAILED",
            "REFERENCE_BLOCKED",
            "cannot change the record: the change would leave a reference to a missing record",
        ],
        stored: [{ id: "u1" }, { id: "u3" }],
        pins: [{ id: "p1" }, { id: "u2" }],
        installs: [{ id: "i2" }],
    });
});

test("write replica rows in savepoints", async () => {
    // replicate installs, whose home rows of a stack need its arguments
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({ name: "main", tables: [], replicated: [install] }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;

    // copy an install with masked arguments in a rolled back savepoint, then another in a kept one
    const copy = (transaction: DatabaseConnection, id: string) =>
        transaction.upsert(install, [{ id, scope: "other", export: "./stack" }]);
    let undone: unknown;
    await database.transaction((transaction) =>
        transaction.log.asReplica(async () => {
            undone = await refusal(() =>
                transaction.transaction(async (savepoint) => {
                    await copy(savepoint, "u1");
                    throw DatabaseError.of("RECORD_INVALID", "copy is invalid: undone");
                }),
            );
            await transaction.transaction((savepoint) => copy(savepoint, "u2"));
        }),
    );

    // expect the kept savepoint's install, written as a replica's with its arguments masked
    const stored = await database.select({ id: install.id }).from(install);
    expect({ undone, stored }).toEqual({
        undone: ["BAD_REQUEST", "RECORD_INVALID", "copy is invalid: undone"],
        stored: [{ id: "u2" }],
    });
});

test("key home rows uniquely", async () => {
    // replicate tags into a database that writes its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({ name: "main", tables: [], replicated: [tag] }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const write = (run: (transaction: DatabaseConnection) => PromiseLike<unknown>) =>
        database.transaction(async (transaction) => {
            await run(transaction);
        });

    // tag a version, then move the tag by its unique key
    await write((transaction) =>
        transaction
            .insert(tag)
            .values([
                { id: "t1", scope: "home", parentId: "notes", name: "latest", version: "1.0.0" },
            ]),
    );
    await write((transaction) =>
        transaction
            .insert(tag)
            .values([
                { id: "t2", scope: "home", parentId: "notes", name: "latest", version: "1.1.0" },
            ])
            .onConflictDoUpdate({ target: [tag.parentId, tag.name], set: { version: "1.1.0" } }),
    );

    // refuse a second home tag of one name
    const duplicate = await refusal(() =>
        write((transaction) =>
            transaction.insert(tag).values([
                {
                    id: "t3",
                    scope: "home",
                    parentId: "notes",
                    name: "latest",
                    version: "1.0.0",
                },
            ]),
        ),
    );

    // copy another home's tag of the same name
    await write((transaction) =>
        transaction.log.asReplica(() =>
            transaction.upsert(tag, [
                { id: "u1", scope: "other", parentId: "notes", name: "latest", version: "9.0.0" },
            ]),
        ),
    );

    // expect the home's duplicate refused and the replica kept beside the home's moved tag
    const tags = await database
        .select({ id: tag.id, version: tag.version })
        .from(tag)
        .orderBy(asc(tag.id));
    expect({ duplicate, tags }).toEqual({
        duplicate: ["CONFLICT", "ROW_EXISTS", "a record with the same unique key already exists"],
        tags: [
            { id: "t1", version: "1.1.0" },
            { id: "u1", version: "9.0.0" },
        ],
    });
});

test("refuse a database in a newer format before reading its replicas", async () => {
    const database = await open([folderOne]);
    const replicated = new Set([folderOne[TABLE].sqlName]);
    await database.migrate([folderOne], { scope: TEST_SCOPE, replicated });

    // write a newer format and a state table without its replica flag
    await database.executeScript(
        [
            `UPDATE ${placed(LOG_EPOCH, database.state)} SET format = 'destack.db.database/5'`,
            `ALTER TABLE ${placed(STATE, database.state)} DROP COLUMN is_replicated`,
        ].join(";\n"),
        new Set(),
    );

    // refuse it with the range this code reads, before reading which tables it replicates
    expect(await refusal(database.migrate([folderOne], { scope: TEST_SCOPE, replicated }))).toEqual(
        [
            "INTERNAL_SERVER_ERROR",
            "MIGRATION_BROKEN",
            "database is not supported: format 'destack.db.database/5' is not supported: this reads 'destack.db.database/3' to 'destack.db.database/4': create the database again",
        ],
    );
});

test("write the present format into a database of an earlier one", async () => {
    // migrate a table, and write the format before
    const database = await open([folderOne]);
    await database.migrate([folderOne], { scope: TEST_SCOPE });
    await database.executeScript(
        `UPDATE ${placed(LOG_EPOCH, database.state)} SET format = 'destack.db.database/3'`,
        new Set(),
    );
    const read = async () => ({
        formats: await database.execute(
            sql`SELECT format FROM ${sql.relation(LOG_EPOCH)}`,
            schema.object({ format: schema.string() }),
        ),
        rules: (await readState(database)).map(({ state: { restore } }) => restore),
    });
    const before = await read();

    // migrate it to another rule for a restore
    const changed = defineTable(
        "folder",
        { id: text("id").primaryKey(), extra: text("extra") },
        { restore: "missing" },
        CURRENT_RELEASE,
    );
    await database.migrate([changed], { scope: TEST_SCOPE });
    expect([before, await read()]).toEqual([
        { formats: [{ format: "destack.db.database/3" }], rules: [undefined] },
        { formats: [{ format: "destack.db.database/4" }], rules: ["missing"] },
    ]);
});

/** The version of an engine after this one. */
const LATER_ENGINE = Version.parse("9999.1.0");

/** Record a later engine as the one that last changed some tables. */
async function recordLaterEngine(
    database: DatabaseConnection,
    names: readonly string[],
): Promise<void> {
    for (const name of names) {
        // write the table's record with the later engine
        const [row] = await database.execute(
            sql`SELECT state FROM ${sql.relation(STATE)} WHERE "table" = ${name}`,
            schema.object({ state: schema.string() }),
        );
        const record = schema.jsonObject().parse(JSON.parse(present(row, "the record").state));
        const later = JSON.stringify({ ...record, engine: LATER_ENGINE });
        await database.transaction(
            async (transaction) =>
                await transaction.run(
                    sql`UPDATE ${sql.relation(STATE)} SET state = ${later} WHERE "table" = ${name}`,
                ),
        );
    }
}

/** Read the engine and the columns each table's record has. */
async function readRecords(database: DatabaseConnection) {
    return (await readState(database)).map(({ state, engine }) => ({
        table: state.table.name,
        engine,
        columns: state.table.columns.map((column) => column.name),
    }));
}

test("leave the tables a newer engine changed", async () => {
    // apply tasks under a later engine
    const database = await open([taskOne]);
    await database.migrate([taskTwo], { scope: TEST_SCOPE });
    await recordLaterEngine(database, [table(taskTwo)]);

    // plan them without the index beside a new table
    const plain = stateOf([taskTwo]).map((state) => ({
        ...state,
        table: { ...state.table, indexes: [] },
    }));
    const plan = await DatabaseHandle.plan(
        database,
        [plain, stateOf([folderOne])],
        DATABASE_MANAGER,
    );
    await applyPlan(database, plan, DATABASE_MANAGER, TEST_SCOPE);

    // expect a step for the new table alone
    expect({ plan: review(plan), records: await readRecords(database) }).toEqual({
        plan: [`safe create table/${table(folderOne)}: create table`],
        records: [
            { table: table(folderOne), engine: ENGINE, columns: ["id", "extra"] },
            {
                table: table(taskTwo),
                engine: LATER_ENGINE,
                columns: stateOf([taskTwo]).flatMap((state) =>
                    state.table.columns.map((column) => column.name),
                ),
            },
        ],
    });
});

test("refuse a release changing a table a newer engine changed", async () => {
    // apply preferences under a later engine
    const database = await open([preferenceOne]);
    await database.migrate([preferenceOne], { scope: TEST_SCOPE });
    await recordLaterEngine(database, [table(preferenceOne)]);

    // plan the next release with a theme
    const refused = await database.migrate([preferenceThemed], { scope: TEST_SCOPE }).then(
        () => [],
        (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : error),
    );
    expect(refused).toEqual([
        {
            target: `table/${table(preferenceOne)}`,
            detail: `needs Destack ${LATER_ENGINE}, which changed the table last: this is Destack ${ENGINE}`,
        },
    ]);
});

test("record a newer release's table as it is after a rollback", async () => {
    // roll back to the first release beside a new table
    const database = await open([preferenceOne]);
    await database.migrate([preferenceThemed], { scope: TEST_SCOPE });
    await database.migrate([preferenceOne, folderOne], { scope: TEST_SCOPE });

    // expect the theme in the record and no step for the next release
    const records = await readRecords(database);
    const again = await database.migrate([preferenceThemed, folderOne], { scope: TEST_SCOPE });
    expect({ records, again: review(again) }).toEqual({
        records: [
            { table: table(folderOne), engine: ENGINE, columns: ["id", "extra"] },
            { table: table(preferenceOne), engine: ENGINE, columns: ["id", "mode", "theme"] },
        ],
        again: [],
    });
});

test("drop what no declaration has once its package is purged", async () => {
    // declare folders without their extra column and the notes
    const database = await open([folderOne, searchedNote]);
    await database.migrate([folderOne, searchedNote], { scope: TEST_SCOPE });
    const desired = [stateOf([folderTwo])];
    const kept = await DatabaseHandle.plan(database, desired, DATABASE_MANAGER);

    // purge their package
    const purged = await DatabaseHandle.plan(database, desired, DATABASE_MANAGER, [
        folderOne[TABLE].package.id,
    ]);
    expect({ kept: review(kept), purged: review(purged).toSorted() }).toEqual({
        kept: [],
        purged: [
            TestDatabase.target() === "sqlite"
                ? `destructive replace table/${table(folderTwo)}: rebuild table: drop extra`
                : `destructive delete table/${table(folderTwo)}/column/extra: drop column extra`,
            `destructive delete table/${table(searchedNote)}: drop table`,
        ].toSorted(),
    });
});

test("refuse a purge that leaves a column a newer engine changed", async () => {
    // apply folders with an extra column under a later engine
    const database = await open([folderOne]);
    await database.migrate([folderOne], { scope: TEST_SCOPE });
    await recordLaterEngine(database, [table(folderOne)]);

    // purge their package without declaring the column
    const refused = await DatabaseHandle.plan(database, [stateOf([folderTwo])], DATABASE_MANAGER, [
        folderOne[TABLE].package.id,
    ]).then(
        () => [],
        (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : error),
    );
    expect(refused).toEqual([
        {
            target: `table/${table(folderOne)}`,
            detail: `needs Destack ${LATER_ENGINE}, which changed the table last: this is Destack ${ENGINE}`,
        },
    ]);
});

/** Define a release of styles whose color has a schema. */
function styleRelease(version: string, color: schema.Schema<string>) {
    return defineTable(
        "style",
        {
            id: text("id").primaryKey(),
            style: json("style", schema.object({ color })).notNull(),
        },
        {},
        { package: { ...import.meta.destack.package, version: Version.parse(version) } },
    );
}

test.each([
    { name: "read replicated rows after a release", color: "r", rows: 1 },
    { name: "delete replicated rows a release refuses", color: "red", rows: 0 },
])("$name", async ({ color, rows }) => {
    // store a style in a table whose rows load again
    const earlier = styleRelease("2026.10.0", schema.string());
    const later = styleRelease("2026.11.0", schema.string().max(1));
    const database = await open([earlier]);
    const names = new Set([earlier[TABLE].sqlName]);
    const options = { scope: TEST_SCOPE, replicated: names, reloaded: names };
    await database.migrate([earlier], options);
    await database.insert(earlier).values({ id: "1", style: { color } });

    // migrate to colors of one character
    await database.migrate([later], options);
    expect(await database.select().from(later)).toHaveLength(rows);
});

/** Define styles whose shape reads the size that the edition before it assigns. */
function shapedStyles(size: string) {
    return defineTable(
        "style",
        {
            id: text("id").primaryKey(),
            size: text("size").notNull(),
            shape: json("shape", schema.object({ kind: schema.string().max(5) })).notNull(),
        },
        {
            convert: {
                2: {
                    size: Expression.literal(size),
                },
                3: { shape: Expression.object({ kind: Expression.column("size") }) },
            },
        },
        { package: { ...import.meta.destack.package, version: Version.parse("2026.11.0") } },
    );
}

test.each([
    { name: "convert replicated rows", size: "round", rows: [{ kind: "round" }] },
    { name: "delete invalid converted rows", size: "rounded", rows: [] },
])("$name", async ({ size, rows }) => {
    // store a style in a table whose rows load again
    const earlier = defineTable(
        "style",
        { id: text("id").primaryKey() },
        {},
        { package: { ...import.meta.destack.package, version: Version.parse("2026.10.0") } },
    );
    const later = shapedStyles(size);
    const database = await open([earlier]);
    const names = new Set([earlier[TABLE].sqlName]);
    const options = { scope: TEST_SCOPE, replicated: names, reloaded: names };
    await database.migrate([earlier], options);
    await database.transaction(
        async (transaction) =>
            await transaction.log.asReplica(
                async () => await transaction.insert(earlier).values({ id: "1" }),
            ),
    );

    // convert it through two editions
    await database.migrate([later], options);
    const converted = await database.select({ shape: later.shape }).from(later);
    expect(converted.map(({ shape }) => shape)).toEqual(rows);
});

test("delete the rows of a reloaded table alone", async () => {
    // store a folder in a replicated table
    const short = defineTable(
        "folder",
        { id: text("id").primaryKey(), extra: text("extra").validate(schema.string().max(1)) },
        {},
        { package: { ...import.meta.destack.package, version: Version.parse("2026.11.0") } },
    );
    const name = folderOne[TABLE].sqlName;
    const migrate = async (reloaded: ReadonlySet<string>) => {
        const database = await open([folderOne]);
        const options = { scope: TEST_SCOPE, replicated: new Set([name]), reloaded };
        await database.migrate([folderOne], options);
        await database.insert(folderOne).values({ id: "1", extra: "long" });

        // migrate to folders with a short extra
        const outcome = await database.migrate([short], options).then(
            () => "migrated",
            (error: unknown) => (ResourceError.is(error, "PLAN_BLOCKED") ? "blocked" : error),
        );
        const rows = await database.select({ id: folderOne.id }).from(folderOne);

        return { outcome, rows: rows.length };
    };

    // expect the rows deleted only where a home sends them again
    expect({ other: await migrate(new Set()), reloaded: await migrate(new Set([name])) }).toEqual({
        other: { outcome: "blocked", rows: 1 },
        reloaded: { outcome: "migrated", rows: 0 },
    });
});
