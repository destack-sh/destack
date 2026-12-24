import { Format } from "@destack/schema";

/** The SQL name of the applied state table. */
export const STATE = "__destack_state";

/** The table with a stamp per declaration a manager's tables meet: its digest. */
export const STAMP = "__destack_stamps";

/** The manager of a database's own tables. */
export const DATABASE_MANAGER = "database";

/** The format of a database on disk: its log's and its state's tables. */
export const DATABASE_FORMAT = new Format("@destack/db", "database", { current: 3, oldest: 3 });
