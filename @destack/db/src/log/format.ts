import { Format } from "@destack/schema";
import type { DatabaseConnection } from "../database/connection.ts";
import { literal, quote } from "../dialect/quote.ts";
import type { Listing } from "../migration/state.ts";
import { relation } from "../table/namespace.ts";
import { LOG_CHECKPOINT, LOG_EPOCH } from "./schema.ts";

/** The SQL name of the applied state table. */
export const STATE = "__destack_state";

/** The table with each manager's last applied declaration digest. */
export const STAMP = "__destack_stamp";

/** The manager of a database's own tables. */
export const DATABASE_MANAGER = "database";

/** The column of the state and stamp tables with the manager that applied a row. */
export const MANAGER_COLUMN = "manager";

/** The checkpoint column the format after 7 adds, for each continued job's next wake. */
export const WAKES_COLUMN = "wakes";

/** The format of a database on disk: its log's tables. */
export const DATABASE_FORMAT = new Format<typeof upgradeOutdated>("@destack/db", "database", {
    current: 8,
    oldest: 7,
    steps: {
        /** Add the managers and the checkpoints' wakes, and drop the one stamp. */
        7: upgradeOutdated,
    },
});

/** Upgrade a database's tables in an older format to the current format. */
async function upgradeOutdated(
    database: DatabaseConnection,
    listing: Listing,
    owner: string,
): Promise<void> {
    // record the database as the manager of every table its one declaration applied
    const { namespace } = database.state;
    const state = relation(STATE, namespace);
    const stamp = relation(STAMP, namespace);
    const guard = database.dialect === "postgresql" ? "IF NOT EXISTS " : "";
    if (listing.outdated.includes(state)) {
        await database.executeScript(
            `ALTER TABLE ${quote(state)} ADD COLUMN ${guard}${MANAGER_COLUMN} TEXT NOT NULL DEFAULT ${literal(DATABASE_MANAGER)}`,
            new Set(),
        );
    }

    // drop its one stamp, which the next migration writes again for its manager
    if (listing.outdated.includes(stamp)) {
        await database.executeScript(`DROP TABLE IF EXISTS ${quote(stamp)}`, new Set());
    }

    // add the checkpoints' wakes, and stamp the epoch with the current format and the owner's scope
    const checkpoint = relation(LOG_CHECKPOINT, namespace);
    if (listing.outdated.includes(checkpoint)) {
        const epoch = relation(LOG_EPOCH, namespace);
        await database.executeScript(
            [
                `ALTER TABLE ${quote(checkpoint)} ADD COLUMN ${guard}${WAKES_COLUMN} TEXT NOT NULL DEFAULT '{}'`,
                `UPDATE ${quote(epoch)} SET format = ${literal(DATABASE_FORMAT.tag)}, scope = COALESCE(scope, ${literal(owner)})`,
            ].join(";\n"),
            new Set(),
        );
    }
}
