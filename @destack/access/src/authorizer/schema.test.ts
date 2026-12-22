import { defineTable, text, TABLE } from "@destack/db";
import { expect, test } from "@destack/test";
import { Authorizer } from "../authorizer.ts";
import { Policy, through } from "../index.ts";
import { group, homeMappings, policies, testModule } from "../test/fixture.ts";

/** Entries reading through their group. */
const entryTable = defineTable("example_entry", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    group: text("group").notNull(),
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
