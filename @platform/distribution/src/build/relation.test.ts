import accountPackage from "@destack/account/package";
import bridgePackage from "@destack/bridge/package";
import connectionPackage from "@destack/connection/package";
import { defineDatabase, sql, TABLE, type Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import financePackage from "@destack/finance/package";
import forgePackage from "@destack/forge/package";
import installationPackage from "@destack/installation/package";
import machinePackage from "@destack/machine/package";
import messagePackage from "@destack/message/package";
import notificationPackage from "@destack/notification/package";
import { type ObjectType, type Package, RelationGraph, tablesOf } from "@destack/object";
import objectPackage from "@destack/object/package";
import observabilityPackage from "@destack/observability/package";
import registryPackage from "@destack/registry/package";
import relayPackage from "@destack/relay/package";
import { schema } from "@destack/schema";
import settingPackage from "@destack/setting/package";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import updatePackage from "@destack/update/package";
import vaultPackage from "@destack/vault/package";
import workflowPackage from "@destack/workflow/package";

/** The packages with the engine's object types. */
const PACKAGES: readonly (Pick<Package, "tables"> & {
    readonly objects: Readonly<Record<string, ObjectType>>;
})[] = [
    accountPackage,
    bridgePackage,
    connectionPackage,
    financePackage,
    forgePackage,
    installationPackage,
    machinePackage,
    messagePackage,
    notificationPackage,
    objectPackage,
    observabilityPackage,
    registryPackage,
    relayPackage,
    settingPackage,
    updatePackage,
    vaultPackage,
    workflowPackage,
];

test("follow every relation through an index", async () => {
    // read the tables of every stored type
    const graph = new RelationGraph(PACKAGES.flatMap((each) => Object.values(each.objects)));
    const stored = graph.objects.filter(({ storage }) => storage === "durable");
    const tables = [...new Set(stored.map(({ table }) => table))];

    // create every table of the packages
    const environment = testSimulation().environment("relations");
    const opened = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: PACKAGES, follows: [], tables: [] }),
        }),
        { environment, isMigrated: true },
    );
    onTestFinished(() => opened.close());

    // list the columns of both ends of each relation
    const joins = tables.flatMap((table) =>
        Object.values(graph.relations.of(table)).flatMap(({ on, table: related }) => {
            // take the columns of a key
            if (on.kind === "key") {
                return [
                    { table: related, column: on.column },
                    { table, column: on.parent },
                ];
            }
            // take the columns of a junction
            else if (on.kind === "junction") {
                return [
                    { table: on.table, column: on.from.column },
                    { table: on.table, column: on.to.column },
                    { table: related, column: on.to.key },
                ];
            }
            // take the parent of a tree
            else {
                return [{ table, column: on.column }];
            }
        }),
    );
    const named = new Map(
        joins
            .filter(({ table }) => tables.includes(table))
            .map((join) => [`${join.table[TABLE].sqlName}.${join.column}`, join]),
    );

    // expect no scan
    const scans: string[] = [];
    for (const [name, { table, column }] of named) {
        if (await isScan(opened.database, table, column)) {
            scans.push(name);
        }
    }
    expect(scans).toEqual([]);
});

/** Report whether a lookup of rows by a column scans their table. */
async function isScan(
    database: TestDatabase["database"],
    table: Table,
    column: string,
): Promise<boolean> {
    const lookup = sql`SELECT 1 FROM ${table} WHERE ${table[TABLE].column(column)} = 'a'`;

    return database.transaction(async (transaction) => {
        // read SQLite's one step
        if (database.dialect === "sqlite") {
            const Step = schema.looseObject({ detail: schema.string() });
            const steps = await transaction.execute(sql`EXPLAIN QUERY PLAN ${lookup}`, Step);

            return steps.some(({ detail }) => detail.startsWith("SCAN"));
        }

        // read PostgreSQL's plan where a sequential scan is the last resort
        await transaction.run(sql`SET LOCAL enable_seqscan = off`);
        const Line = schema.object({ "QUERY PLAN": schema.string() });
        const lines = await transaction.execute(sql`EXPLAIN ${lookup}`, Line);

        return lines.some((line) => line["QUERY PLAN"].includes("Seq Scan"));
    });
}
