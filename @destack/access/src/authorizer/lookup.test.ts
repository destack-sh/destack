import {
    asc,
    combine,
    defineDatabase,
    defineTable,
    eq,
    integer,
    render,
    sql,
    Table,
    TABLE,
    text,
} from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { nth, schema } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { AccessContext, Caller } from "../context/index.ts";
import {
    anyone,
    exclusion,
    intersection,
    Policy,
    principal,
    relation,
    resource,
    through,
    union,
} from "../declare/index.ts";
import type { GrantPermission } from "../grant/permission.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship } from "../relationship/table.ts";
import { accessTables } from "../replica/replica.ts";
import { EDITOR_ROLE, Role, VIEWER_ROLE } from "../role/index.ts";
import { TestAccess } from "../test/access.ts";
import { group, groupTable, module1, space } from "../test/fixture.ts";
import { Authorizer } from "./authorizer.ts";
import { Check } from "./check.ts";
import type { TableMapping } from "./mapping.ts";

/** The number of random spaces each dialect checks. */
const MODELS = 48;

/** The time of every request. */
const NOW = 1000;

/** The grant that a person acts under for another. */
const GRANT = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-000000000001");

/** The rows of each type. */
const ROWS = 8;

/** The people and groups shared with. */
const PEOPLE = ["alice", "bob", "carol", "dave"].map((id) =>
    principal.user.reference(Scope.universe.id, id),
);

/** What a type shared by its author declares. */
const SHARED = {
    attributes: { access: "string" },
    private: { access: "private" },
    grantedBy: "manage",
    reserved: ["manage"],
} as const;

/** The subjects of a share. */
const SUBJECTS = [principal.user, group.members("member"), anyone.all()];

/** Folders in folders. */
const folder = new Policy(module1.package, {
    ...SHARED,
    name: "folder",
    relations: {
        author: { subjects: [principal.user], grantedBy: null },
        parent: { subjects: ["folder"], grantedBy: null },
        guest: { subjects: SUBJECTS },
        editor: { subjects: SUBJECTS },
    },
    permissions: {
        manage: relation("author"),
        write: union(relation("author"), relation("editor")),
        read: union(relation("author"), relation("guest")),
    },
});

/** Remarks on any object. */
const remark = new Policy(module1.package, {
    name: "remark",
    relations: { parent: { subjects: [], open: true, grantedBy: null } },
    permissions: { read: through("parent", "read"), write: through("parent", "write") },
    reserved: ["read", "write"],
});

/** Links between two objects of any type. */
const link = new Policy(module1.package, {
    name: "link",
    relations: {
        parent: { subjects: [], open: true, grantedBy: null },
        target: { subjects: [], open: true, grantedBy: null },
    },
    permissions: { read: intersection(through("parent", "read"), through("target", "read")) },
    reserved: ["read"],
});

/** Notices about any object, read by their recipient. */
const notice = new Policy(module1.package, {
    name: "notice",
    relations: {
        parent: { subjects: [], open: true, grantedBy: null },
        recipient: { subjects: [principal.user], grantedBy: null },
        editor: { subjects: SUBJECTS, grantedBy: null },
    },
    permissions: {
        read: intersection(relation("recipient"), through("parent", "read")),
        write: intersection(
            through("parent", "write"),
            union(relation("recipient"), relation("editor")),
        ),
    },
    reserved: ["read", "write"],
});

/** Tasks in a folder, read by their assignee. */
const task = new Policy(module1.package, {
    ...SHARED,
    name: "task",
    relations: {
        author: { subjects: [principal.user], grantedBy: null },
        assignee: { subjects: [principal.user], grantedBy: null },
        folder: { subjects: [folder], grantedBy: null },
        guest: { subjects: SUBJECTS },
        editor: { subjects: SUBJECTS },
    },
    permissions: {
        manage: relation("author"),
        write: union(relation("author"), relation("editor"), through("folder", "write")),
        read: union(
            relation("author"),
            relation("assignee"),
            relation("guest"),
            through("folder", "read"),
        ),
    },
    contributes: [
        { policy: remark, relation: "parent" },
        { policy: notice, relation: "parent" },
        { policy: link, relation: "parent" },
        { policy: link, relation: "target" },
    ],
});

/** Results of a task, hidden while they are drafts. */
const result = new Policy(module1.package, {
    name: "result",
    attributes: { access: "string" },
    relations: {
        task: { subjects: [task], grantedBy: null },
        runner: { subjects: [folder] },
    },
    permissions: {
        read: exclusion(through("task", "read"), resource({ access: "private" })),
        write: union(
            through("runner", "read"),
            intersection(resource({ access: "open" }), through("task", "write")),
        ),
    },
    grantedBy: "write",
    reserved: ["read", "write"],
});

/** Visits, whose rows live in another database. */
const visit = new Policy(module1.package, {
    ...SHARED,
    name: "visit",
    relations: {
        author: { subjects: [principal.user], grantedBy: null },
        guest: { subjects: SUBJECTS },
    },
    permissions: {
        manage: relation("author"),
        read: union(relation("author"), relation("guest")),
    },
    contributes: [
        { policy: remark, relation: "parent" },
        { policy: link, relation: "target" },
    ],
});

/** Define a table of a type with its columns to people and other objects. */
function rowsOf(name: string) {
    return defineTable(
        `lookup_${name}`,
        {
            id: text("id").primaryKey(),
            scope: text("scope").notNull(),
            position: integer("position").notNull(),
            access: text("access").notNull(),
            author: text("author").notNull(),
            assignee: text("assignee"),
            folder: text("folder"),
            task: text("task"),
            parentPackageId: text("parent_package_id"),
            parentType: text("parent_type"),
            parentId: text("parent_id"),
            targetPackageId: text("target_package_id"),
            targetType: text("target_type"),
            targetId: text("target_id"),
        },
        { tree: { id: "id", scope: "scope", parent: "folder" } },
    );
}

/** The tables of the types. */
const tables = {
    folder: rowsOf("folder"),
    task: rowsOf("task"),
    result: rowsOf("result"),
    remark: rowsOf("remark"),
    link: rowsOf("link"),
    notice: rowsOf("notice"),
};

/** The tables that the database stores. */
const stored = [...accessTables, groupTable, ...Object.values(tables)];

/** Map a relation to an object of any type. */
function open(name: "parent" | "target") {
    return {
        column: `${name}Id`,
        subject: { packageId: `${name}PackageId`, type: `${name}Type`, scope: "scope" },
    };
}

/** The columns of a relation to a person. */
const PERSON = { scope: Scope.universe.id };

/** The types with their rows. */
const mappings: TableMapping[] = [
    { policy: group, table: groupTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    {
        policy: folder,
        table: tables.folder,
        id: "id",
        scope: "scope",
        attributes: { access: "access" },
        relations: { author: { ...PERSON, column: "author" }, parent: { column: "folder" } },
        parent: "parent",
    },
    {
        policy: task,
        table: tables.task,
        id: "id",
        scope: "scope",
        attributes: { access: "access" },
        relations: {
            author: { ...PERSON, column: "author" },
            assignee: { ...PERSON, column: "assignee" },
            folder: { column: "folder" },
        },
        parent: "folder",
    },
    {
        policy: result,
        table: tables.result,
        id: "id",
        scope: "scope",
        attributes: { access: "access" },
        relations: { task: { column: "task" } },
    },
    {
        policy: remark,
        table: tables.remark,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { parent: open("parent") },
    },
    {
        policy: link,
        table: tables.link,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { parent: open("parent"), target: open("target") },
    },
    {
        policy: notice,
        table: tables.notice,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { parent: open("parent"), recipient: { ...PERSON, column: "author" } },
    },
    {
        policy: visit,
        table: rowsOf("visit"),
        id: "id",
        scope: "scope",
        attributes: { access: "access" },
        relations: { author: { ...PERSON, column: "author" } },
    },
];

/** The permissions listed by. */
const PERMISSIONS = [
    folder.permission("read"),
    folder.permission("write"),
    folder.permission("manage"),
    task.permission("read"),
    task.permission("write"),
    result.permission("read"),
    result.permission("write"),
    remark.permission("read"),
    remark.permission("write"),
    link.permission("read"),
    notice.permission("read"),
    notice.permission("write"),
];

/** Draw numbers from a seeded sequence. */
function random(seed: number) {
    let state = seed;

    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

test.each(Array.from({ length: MODELS }, (_, model) => model))(
    "list every row a check allows, space %i",
    async (model) => {
        // open a space, in an organization or in the universe
        await using simulation = testSimulation();
        const environment = simulation.environment("access");
        const storage = await TestDatabase.create(
            defineDatabase({
                name: "lookup",
                tables: stored,
            }),
            { environment, isMigrated: true },
        );
        onTestFinished(() => storage.close());
        const { database } = storage;
        const recorded = new TestAccess(database, environment);
        const draw = random(model + 1);
        const isDeep = draw() < 0.5;
        const organization = space.reference(Scope.universe.id, "org");
        const personal = space.reference(isDeep ? "org" : Scope.universe.id, "personal");
        await recorded.replicateScope(organization, space);
        await recorded.replicateScope(personal, space);

        // draw values from the model's sequence
        const pick = <Value>(values: readonly Value[]) =>
            nth(values, Math.floor(draw() * values.length));
        const maybe = <Value>(value: Value, chance: number) => (draw() < chance ? value : null);

        // write rows of each type, a third of them private, each in rows written before
        const packageId = module1.package.id;
        const place = (type: string, position: number) =>
            `${type}-${Math.floor(draw() * position)}`;
        const any = (name: "parent" | "target") => {
            const type = pick(["folder", "task"] as const);

            return {
                [`${name}PackageId`]: packageId,
                [`${name}Type`]: type,
                [`${name}Id`]: place(type, ROWS),
            };
        };
        const row = (type: string, position: number) => ({
            id: `${type}-${position}`,
            scope: "personal",
            position,
            access: draw() < 0.3 ? "private" : "open",
            author: pick(PEOPLE).id,
        });
        const positions = Array.from({ length: ROWS }, (_, position) => position);
        await database.insert(tables.folder).values(
            positions.map((position) => ({
                ...row("folder", position),
                folder: position === 0 ? null : maybe(place("folder", position), 0.7),
            })),
        );
        await database.insert(tables.task).values(
            positions.map((position) => ({
                ...row("task", position),
                assignee: maybe(pick(PEOPLE).id, 0.3),
                folder: maybe(place("folder", ROWS), 0.8),
            })),
        );
        await database.insert(tables.result).values(
            positions.map((position) => ({
                ...row("result", position),
                task: place("task", ROWS),
            })),
        );
        await database
            .insert(tables.remark)
            .values(
                positions.map((position) => ({ ...row("remark", position), ...any("parent") })),
            );
        await database
            .insert(tables.notice)
            .values(
                positions.map((position) => ({ ...row("notice", position), ...any("parent") })),
            );
        await database.insert(tables.link).values(
            positions.map((position) => ({
                ...row("link", position),
                ...any("parent"),
                ...any("target"),
            })),
        );

        // share scopes and objects with people, groups and anyone, some past or future
        await database.insert(groupTable).values([{ id: "g1", scope: "personal" }]);
        const team = group.reference("personal", "g1");
        const members = { ...team, relation: "member" };
        const subjects: Subject[] = [...PEOPLE, members, anyone.reference("*", "*")];
        const shared = () => {
            const kind = draw();
            const target = pick([
                folder.reference("personal", place("folder", ROWS)),
                task.reference("personal", place("task", ROWS)),
            ]);

            // give a role on a scope
            if (kind < 0.2) {
                const roles = [VIEWER_ROLE.id, EDITOR_ROLE.id, Role.OWNER.id];

                return { object: pick([personal, organization]), role: pick(roles) };
            }
            // give a role on an object
            else if (kind < 0.5) {
                return { object: target, role: pick([VIEWER_ROLE.id, EDITOR_ROLE.id]) };
            }
            // relate a guest or an editor
            else if (kind < 0.75) {
                return { object: target, relation: pick(["guest", "editor"]) };
            }
            // relate an editor of a notice
            else if (kind < 0.85) {
                return {
                    object: notice.reference("personal", `notice-${Math.floor(draw() * ROWS)}`),
                    relation: "editor",
                };
            }
            // relate the folder of a result's runner
            else {
                return {
                    object: result.reference("personal", `result-${Math.floor(draw() * ROWS)}`),
                    relation: "runner",
                    subject: folder.reference("personal", place("folder", ROWS)),
                };
            }
        };
        const relationships = [
            { object: team, relation: "member", subject: pick(PEOPLE) },
            ...Array.from({ length: 7 }, () => ({ subject: pick(subjects), ...shared() })),
        ].map((share, position) => {
            const createdAt = pick([1, 1, 1, NOW + 1]);
            const expiresAt = createdAt > NOW ? null : pick([null, null, NOW, NOW + 1000]);
            const id = `relationship-01996ab0-0000-7000-8000-0000000003${String(position).padStart(2, "0")}`;

            return {
                ...Relationship.encode({ ...share, id, createdAt, expiresAt }),
                isMemberOnly: false,
            };
        });
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(accessRelationship)
                    .values(
                        relationships.map((each) =>
                            Table.completeRow(
                                accessRelationship,
                                Table.values(accessRelationship, each),
                            ),
                        ),
                    )
                    .onConflictDoNothing(),
        );

        // decide each type's rows as one caller, with or without a limited grant
        const authorizer = new Authorizer(
            [space, group, folder, task, result, remark, link, notice, visit],
            mappings,
            { tables: new Set(stored) },
        );
        const snapshot = database.snapshot();
        const missing: string[] = [];
        const extra: string[] = [];
        const types = await Promise.all(
            PERMISSIONS.map(async (permission) => {
                const { table } = authorizer.schema.requireMapping(permission);
                const rows = await database
                    .select()
                    .from(table)
                    .orderBy(asc(table[TABLE].column("id")));

                return { permission, table, rows };
            }),
        );
        const entry = (): GrantPermission => {
            const type = pick([folder, task, result, remark]);
            const permission =
                draw() < 0.1 ? "*" : type.permission(draw() < 0.5 ? "read" : "write");
            const at = maybe(pick(["personal", "org", "elsewhere"]), 0.4);
            const id = permission === "*" ? null : maybe(place(type.name, ROWS), 0.6);

            return {
                permission,
                ...(id === null ? {} : { objectId: id }),
                ...(at === null ? {} : { scope: at }),
            };
        };
        const contexts = [
            ...[...PEOPLE, personal].map((subject) => AccessContext.of(Caller.of(subject), NOW)),
            AccessContext.of(Caller.anonymous(), NOW),
            ...PEOPLE.slice(0, 2).map((subject) => ({
                ...AccessContext.of(Caller.of(subject), NOW),
                actors: [pick(PEOPLE)],
                grants: [GRANT],
                permissions: [entry(), entry()],
            })),
        ];
        const context = nth(contexts, model % contexts.length);
        const access = await authorizer.resolve(snapshot, "personal", context);
        for (const { permission, table, rows } of types) {
            const [key, scope] = [table[TABLE].column("id"), table[TABLE].column("scope")];
            const { permitted } = await new Check(authorizer, snapshot, access).decide(
                permission,
                rows,
            );

            // read the candidates, and those for sure, away and at home
            const named = [snapshot, [permission], access] as const;
            const some = combine(
                [
                    await authorizer.candidates(...named, "some"),
                    await authorizer.candidates(...named, "some", { isHome: true }),
                ],
                "AND",
            );
            const all = combine(
                [
                    await authorizer.candidates(...named, "all"),
                    await authorizer.candidates(...named, "all", { isHome: true }),
                ],
                "OR",
            );
            const found = await database
                .select({
                    id: key,
                    some: sql`CASE WHEN ${some} THEN 1 ELSE 0 END`.mapWith(Number),
                    all: sql`CASE WHEN ${all} THEN 1 ELSE 0 END`.mapWith(Number),
                })
                .from(table)
                .where(eq(scope, "personal"));
            const byId = new Map(found.map((each) => [each.id, each]));

            // collect the permitted rows that are no candidates, and the refused ones for sure
            for (const [position, object] of rows.entries()) {
                const id = schema.string().parse(object["id"]);
                const name = `${JSON.stringify([context.subject, context.permissions])} ${permission.type}.${permission.name} ${id}`;
                const candidate = byId.get(id);
                if (permitted.has(position) && candidate?.some !== 1) {
                    missing.push(name);
                } else if (!permitted.has(position) && candidate?.all === 1) {
                    extra.push(name);
                }
            }
        }

        // expect every permitted row among the candidates, and no refused one for sure
        expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    },
);

test("find an intersection by its relation alone", async () => {
    // open an empty space
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const definition = defineDatabase({ name: "lookup", tables: stored });
    const storage = await TestDatabase.create(definition, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const snapshot = database.snapshot();
    await new TestAccess(database, environment).replicateScope(
        space.reference(Scope.universe.id, "personal"),
        space,
    );

    // write the statement for a notice's recipient, with few and with all types in the space
    const statement = async (policies: readonly Policy[]) => {
        const known = mappings.filter(({ policy }) => policies.includes(policy));
        const authorizer = new Authorizer([space, ...policies], known, { tables: new Set(stored) });
        const context = AccessContext.of(Caller.of(nth(PEOPLE, 0)), NOW);
        const access = await authorizer.resolve(snapshot, "personal", context);
        const permission = notice.permission("read");
        const candidates = await authorizer.candidates(snapshot, [permission], access, "some");

        const { text: written, tables: read } = render(candidates, database.dialect);

        return { written, read };
    };
    const few = await statement([group, folder, task, remark, link, notice]);
    const all = await statement([group, folder, task, result, remark, link, notice, visit]);

    // expect the same statement, which reads the notices and the shares alone
    expect(all).toEqual({
        written: few.written,
        read: ["destack__access__lookup_notice", "destack__access__relationship"],
    });
});

test("match every row of an owner's space without a walk", async () => {
    // open a space with an owner, who sees everything in it
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const definition = defineDatabase({ name: "lookup", tables: stored });
    const storage = await TestDatabase.create(definition, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const recorded = new TestAccess(database, environment);
    const personal = space.reference(Scope.universe.id, "personal");
    const owner = nth(PEOPLE, 0);
    await recorded.replicateScope(personal, space);
    await recorded.relate({
        id: "relationship-01996ab0-0000-7000-8000-000000000001",
        object: personal,
        role: Role.OWNER.id,
        subject: owner,
        createdAt: 1,
        expiresAt: null,
    });

    // write the statement for remarks on objects of any type
    const authorizer = new Authorizer(
        [space, group, folder, task, result, remark, link, notice, visit],
        mappings,
        { tables: new Set(stored) },
    );
    const snapshot = database.snapshot();
    const context = AccessContext.of(Caller.of(owner), NOW);
    const access = await authorizer.resolve(snapshot, "personal", context);
    const candidates = await authorizer.candidates(
        snapshot,
        [remark.permission("read")],
        access,
        "some",
    );

    // expect the scope alone, without a type the remarks can be on
    const { text: written, tables: read } = render(candidates, "sqlite");
    expect({ written, read }).toEqual({
        written: `(true AND ((("destack__access__lookup_remark"."scope" IN (SELECT value FROM json_each(?1)))) AND true))`,
        read: ["destack__access__lookup_remark"],
    });
});

test("walk along any number of types in one compound", async () => {
    // open an empty space, whose objects a guest finds along many types
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const definition = defineDatabase({ name: "lookup", tables: stored });
    const storage = await TestDatabase.create(definition, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const snapshot = database.snapshot();
    await new TestAccess(database, environment).replicateScope(
        space.reference(Scope.universe.id, "personal"),
        space,
    );
    const authorizer = new Authorizer(
        [space, group, folder, task, result, remark, link, notice, visit],
        mappings,
        { tables: new Set(stored) },
    );
    const context = AccessContext.of(Caller.of(nth(PEOPLE, 0)), NOW);
    const access = await authorizer.resolve(snapshot, "personal", context);
    const permission = remark.permission("read");
    const candidates = await authorizer.candidates(snapshot, [permission], access, "some");

    // count the terms of each compound, by the depth of its parentheses
    const { text: written } = render(candidates, database.dialect);
    const compounds = new Map<string, number>();
    const parentheses: number[] = [];
    for (const [index, token] of [...written.matchAll(/[()]|\bUNION\b/gu)].entries()) {
        if (token[0] === "(") {
            parentheses.push(index);
        } else if (token[0] === ")") {
            parentheses.pop();
        } else {
            const at = parentheses.join(".");
            compounds.set(at, (compounds.get(at) ?? 1) + 1);
        }
    }

    // ask for a permission beside one that takes it, whose walk would be the same again
    const statement = async (names: readonly ("read" | "write")[]) => {
        const asked = names.map((name) => folder.permission(name));
        const found = await authorizer.candidates(snapshot, asked, access, "some");

        return render(found, database.dialect).text;
    };
    const beside = await statement(["read", "write"]);

    // expect a single compound within SQLite's 500-term limit, and the narrower permission's walk alone
    expect({ terms: Math.max(...compounds.values()), beside }).toEqual({
        terms: 14,
        beside: await statement(["write"]),
    });
});
