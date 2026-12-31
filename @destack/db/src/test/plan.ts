import { schema } from "@destack/schema";
import type { DatabaseConnection } from "../database/connection.ts";
import { sql, type SQLWrapper } from "../sql/index.ts";

/** Read the steps of statements' plans without running them. */
export async function planOf(
    database: DatabaseConnection,
    statements: readonly SQLWrapper[],
): Promise<string[]> {
    // explain each statement on a connection
    const isSqlite = database.dialect === "sqlite";
    const steps: string[] = [];
    const explain = async (connection: Pick<DatabaseConnection, "all">) => {
        const command = isSqlite ? sql`EXPLAIN QUERY PLAN` : sql`EXPLAIN (COSTS OFF)`;
        for (const statement of statements) {
            const rows = await connection.all(sql`${command} ${statement}`);
            steps.push(
                ...rows.map((row) =>
                    schema
                        .string()
                        .parse(row[isSqlite ? "detail" : "QUERY PLAN"])
                        .trim(),
                ),
            );
        }
    };

    // explain in PostgreSQL without its preference for scans of small tables
    if (isSqlite) {
        await explain(database);
    } else {
        await database.transaction(async (transaction) => {
            await transaction.run(sql`SET LOCAL enable_seqscan = off`);
            await explain(transaction);
        });
    }

    return steps;
}
