import { defineTable, text, TABLE } from "@destack/db";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Authorizer, DECISION_FORMAT } from "../authorizer.ts";
import { Policy, principal, relation, through } from "../index.ts";
import { DECISIONS } from "../test/decisions.ts";
import { group, homeMappings, policies, testModule } from "../test/fixture.ts";

/** Entries reading through their group. */
const entryTable = defineTable("example_entry", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    group: text("group").notNull(),
});

/** Users reading through their team. */
const userTable = defineTable("example_user", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    team: text("team").notNull(),
});

test("depend on a relation's subject type given by reference", () => {
    // relate entries to groups by type reference, or by policy
    const reference = { packageId: group.definition.packageId, type: group.definition.name };
    const dependencies = (subject: Policy | typeof reference) => {
        const entry = new Policy(testModule(1).package, {
            name: "entry",
            relations: { group: { subjects: [subject] } },
            permissions: { read: through("group", "read") },
        });
        const authorizer = new Authorizer(
            [...policies, entry],
            [
                ...homeMappings,
                {
                    policy: entry,
                    table: entryTable,
                    id: "id",
                    scope: "scope",
                    attributes: {},
                    relations: { group: { column: "group" } },
                },
            ],
        );

        return authorizer.schema
            .dependencyTables([entryTable])
            .map((table) => table[TABLE].name)
            .toSorted();
    };

    // depend on the group, the tables group members read, and the access tables, either way
    const tables = [
        "example_account",
        "example_entry",
        "example_group",
        "example_region",
        "example_team",
        "grant",
        "relationship",
        "role",
        "role_permission",
        "scope",
    ];
    expect([dependencies(reference), dependencies(group)]).toEqual([tables, tables]);
});

test("depend on a policy representing an intrinsic type", () => {
    // relate entries to the intrinsic user, which a mapped policy represents
    const user = new Policy(principal.user.package, {
        name: principal.user.name,
        relations: { team: { subjects: [group] } },
        permissions: { read: through("team", "read") },
    });
    const entry = new Policy(testModule(1).package, {
        name: "entry",
        relations: { owner: { subjects: [principal.user] } },
        permissions: { read: relation("owner") },
        reserved: ["read"],
    });
    const base = { id: "id", scope: "scope", attributes: {} };
    const authorizer = new Authorizer(
        [...policies, user, entry],
        [
            ...homeMappings,
            { ...base, policy: user, table: userTable, relations: { team: { column: "team" } } },
            {
                ...base,
                policy: entry,
                table: entryTable,
                relations: { owner: { column: "group" } },
            },
        ],
    );

    // depend on the representing policy's table and the groups it reads through
    const names = authorizer.schema
        .dependencyTables([entryTable])
        .map((table) => table[TABLE].name)
        .toSorted();
    expect(names).toEqual([
        "example_account",
        "example_entry",
        "example_group",
        "example_region",
        "example_team",
        "example_user",
        "grant",
        "relationship",
        "role",
        "role_permission",
        "scope",
    ]);
});

test("digest the recorded decisions beside their format", async () => {
    const { crypto } = testSimulation().environment("test");

    // compare the digest beside the tag: a changed decision takes a raised number and a new digest
    expect(await DECISION_FORMAT.describe(DECISIONS, crypto)).toEqual({
        format: "destack.access.decision/2",
        oldest: 2,
        digest: "39f1abd2521823cc0f259a6ac03cebda63fdfe879c044ffbc74e2a14e1a48ee2",
    });
});
