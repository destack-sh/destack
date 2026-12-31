import { defineDatabase, defineTable, index, integer, text, sql, textEnum } from "@destack/db";
import {
    none,
    Policy,
    principal,
    anyone,
    assignee,
    relation,
    union,
    permission,
    through,
    intersection,
    member,
    exclusion,
    resource,
    context,
    type TableMapping,
} from "../index.ts";
import { accessTables } from "../replica/replica.ts";
import { PackageId } from "@destack/package";

/** Declare objects under a fixed test package. */
export function testModule(number: number) {
    const id = PackageId.parse(`package-01996ab0-0000-7000-8000-00000000000${number}`);

    return {
        package: { id, name: `@example/package-${number}`, version: "2026.9.0" },
    };
}
/** The first test package. */
export const module1 = testModule(1);
/** The second test package. */
export const module2 = testModule(2);
/** The third test package. */
export const module3 = testModule(3);

/** The fourth test package, declaring the scope and group types the tests use. */
export const module4 = testModule(4);

/** The authentication sensitive test permissions ask for: several factors in fifteen minutes. */
const RECENT = { assurance: 2, maxAge: 15 * 60 * 1000 };

/** The permissions the test scope and group types grant through roles. */
const OBJECT_PERMISSIONS = { read: none(), write: none(), delete: none(), manage: none() };

/** A universe jurisdiction whose machines and home serve the accounts residing in it. */
export const region = new Policy(module4.package, {
    name: "region",
    relations: { machine: { subjects: [principal.user] }, home: { subjects: [principal.user] } },
    permissions: {
        server: union(relation("machine"), relation("home")),
    },
});

/** Accounts: the root scopes of spaces, with users as members and regions' servers as residents. */
export const account = new Policy(module4.package, {
    name: "account",
    relations: {
        member: { subjects: [principal.user] },
        root: { subjects: [principal.user], grantedBy: "administer", isRequired: true },
        resident: { subjects: [region.members("server")] },
    },
    permissions: {
        ...OBJECT_PERMISSIONS,
        administer: relation("root"),
        serve: relation("resident"),
    },
    grantedBy: "manage",
    reserved: ["administer"],
    elevated: { delete: RECENT, administer: RECENT },
    scope: true,
});

/** A space within an account. */
export const space = new Policy(module4.package, {
    name: "space",
    permissions: OBJECT_PERMISSIONS,
    grantedBy: "manage",
    elevated: { delete: RECENT },
    scope: true,
    partition: true,
});

/** A set of users, installations, nested groups and account members. */
export const group = new Policy(module4.package, {
    name: "group",
    relations: {
        member: {
            subjects: [
                principal.user,
                principal.installation,
                "group#member",
                account.members("member"),
            ],
        },
    },
    permissions: OBJECT_PERMISSIONS,
    grantedBy: "manage",
});

/** The rules of notes and nested nodes with direct and inherited sharing. */
const NODE = {
    name: "node",
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        parent: { subjects: ["node"], grantedBy: null },
        viewer: {
            subjects: [
                principal.user,
                principal.contact,
                principal.user.all(),
                group.members("member"),
                "team#member",
                anyone.all(),
            ],
        },
        editor: {
            subjects: [
                principal.user,
                group.members("member"),
                principal.installation,
                principal.agent,
                anyone.all(),
            ],
        },
        "subtree-editor": { subjects: [principal.user, anyone.all()] },
        auditor: { subjects: [principal.user, principal.contact], concealed: true },
    },
    permissions: {
        manage: relation("owner"),
        "write-descendant": union(relation("owner"), relation("subtree-editor")),
        write: union(
            relation("owner"),
            relation("editor"),
            relation("subtree-editor"),
            through("parent", "write-descendant", true),
        ),
        read: union(permission("write"), relation("viewer"), relation("auditor")),
        visit: assignee(),
        archive: none(),
    },
    reserved: ["manage"],
    grantedBy: "manage",
} as const;

/** Notes and nested nodes with direct and inherited sharing. */
export const node = new Policy(module1.package, { ...NODE, attributes: {} });

/** Nodes of which the protected ones take only the roles on themselves. */
export const privateNode = new Policy(module1.package, {
    ...NODE,
    attributes: { protected: "number" },
    private: { protected: 1 },
});

/** Teams whose single member is in a field. */
export const team = new Policy(module1.package, {
    name: "team",
    relations: { member: { subjects: [principal.user] } },
    permissions: {},
});

/** Cells constrained by an agent's allowed row and column interval. */
export const cell = new Policy(module2.package, {
    name: "cell",
    attributes: { row: "number", column: "number", locked: "number" },
    context: {
        "first-row": "number",
        "last-row": "number",
        "first-column": "number",
        "last-column": "number",
    },
    relations: { owner: { subjects: [principal.user] } },
    permissions: {
        read: relation("owner"),
        write: intersection(
            relation("owner"),
            resource({
                row: {
                    gte: sql.placeholder("first-row"),
                    lte: sql.placeholder("last-row"),
                },
                column: {
                    gte: sql.placeholder("first-column"),
                    lte: sql.placeholder("last-column"),
                },
                locked: 0,
            }),
        ),
    },
    reserved: ["read", "write"],
});

/** Cells read through their node, private while protected. */
export const privateCell = new Policy(module2.package, {
    name: "cell",
    attributes: { protected: "number" },
    relations: {
        owner: { subjects: [principal.user] },
        parent: { subjects: [node], grantedBy: null },
    },
    permissions: {
        read: union(relation("owner"), through("parent", "read")),
        write: relation("owner"),
    },
    reserved: ["write"],
    private: { protected: 1 },
});

/** World entities combine team membership with authoritative phase and protection. */
export const entity = new Policy(module3.package, {
    name: "entity",
    attributes: { team: "number", protected: "number" },
    context: { team: "number", phase: "string" },
    relations: { owner: { subjects: [principal.user] } },
    permissions: {
        read: relation("owner"),
        enter: member(),
        keep: intersection(relation("owner"), member()),
        write: exclusion(
            intersection(
                resource({ team: { eq: sql.placeholder("team") } }),
                context({ phase: "write" }),
            ),
            resource({ protected: 1 }),
        ),
    },
    elevated: { write: RECENT },
    reserved: ["read", "keep"],
});

/** Real application records shared by the three compact integration examples. */
export const item = defineTable(
    "example_item",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        owner: text("owner").notNull(),
        parent: text("parent"),
        row: integer("row").notNull(),
        column: integer("column").notNull(),
        locked: integer("locked").notNull(),
        team: integer("team").notNull(),
        protected: integer("protected").notNull(),
    },
    { tree: { id: "id", scope: "scope", parent: "parent" } },
);

/** Groups with relationships as members. */
export const groupTable = defineTable("example_group", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** Teams storing their member in a column. */
export const teamTable = defineTable(
    "example_team",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        member: text("member").notNull(),
    },
    { constraints: (teams) => [index("example_team_member").on(teams.member)] },
);

/** Regions, objects living in the universe without a scope column. */
export const regionTable = defineTable("example_region", {
    id: text("id").primaryKey(),
});

/** Accounts, scope objects living in the universe. */
export const accountTable = defineTable("example_account", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** Policies a scope sets for itself or propagates to the scopes inside it. */
export const policyTable = defineTable(
    "example_policy",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        mode: textEnum("mode", ["set", "require"]).notNull(),
        value: text("value").notNull(),
    },
    { log: {} },
);

/** Spaces, scope objects listed by the account containing them. */
export const spaceTable = defineTable("example_space", {
    id: text("id").primaryKey(),
    account: text("account").notNull(),
});

/** Policies a scope sets for itself or requires of the scopes inside it. */
export const policy = new Policy(module4.package, { name: "policy", permissions: {} });

/** Map application records and the indexed parent tree to access declarations. */
export const mappings: TableMapping[] = [
    {
        policy,
        table: policyTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
        propagated: { mode: "require" },
    },
    { policy: group, table: groupTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    { policy: region, table: regionTable, id: "id", attributes: {}, relations: {} },
    {
        policy: team,
        table: teamTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { member: { column: "member", scope: "universe" } },
    },
    ...[node, cell, entity].map((type): TableMapping => ({
        policy: type,
        table: item,
        id: "id",
        scope: "scope",
        attributes: Object.fromEntries(
            Object.keys(type.definition.attributes).map((name) => [name, name]),
        ),
        relations: {
            owner: { column: "owner", scope: "universe" },
            ...(type === node ? { parent: { column: "parent" } } : {}),
        },
    })),
];

/** The mappings of a database that also stores and writes the scope objects. */
export const homeMappings: TableMapping[] = [
    ...mappings,
    {
        policy: account,
        table: accountTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
    },
    { policy: space, table: spaceTable, id: "id", scope: "account", attributes: {}, relations: {} },
];

/** The fixture's policies. */
export const policies = [region, account, space, group, team, node, cell, entity, policy];

/** The fixture's application and access tables. */
export const fixtureTables = [
    item,
    groupTable,
    regionTable,
    teamTable,
    accountTable,
    spaceTable,
    policyTable,
    ...accessTables,
];

/** The fixture database with the application and access tables. */
export const fixtureDatabase = defineDatabase({
    name: "main",
    tables: fixtureTables,
});

/** Application records spanning two isolated scopes. */
export const rows = [
    {
        id: "a",
        scope: "personal",
        owner: "alice",
        parent: null,
        row: 1,
        column: 1,
        locked: 0,
        team: 1,
        protected: 0,
    },
    {
        id: "b",
        scope: "personal",
        owner: "alice",
        parent: "a",
        row: 2,
        column: 1,
        locked: 0,
        team: 1,
        protected: 1,
    },
    {
        id: "c",
        scope: "personal",
        owner: "alice",
        parent: "b",
        row: 3,
        column: 1,
        locked: 1,
        team: 2,
        protected: 0,
    },
    {
        id: "d",
        scope: "work",
        owner: "alice",
        parent: null,
        row: 1,
        column: 1,
        locked: 0,
        team: 1,
        protected: 0,
    },
];
