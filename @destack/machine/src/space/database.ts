import type { DatabaseKind, DatabaseState, TableState } from "@destack/db";
import { type DatabaseConnection, DatabaseHandle, type DatabaseHost } from "@destack/db/database";
import type { Plan, ResourceRecord } from "@destack/resource";
import type { Digest } from "@destack/schema";
import { SPACE_PROVIDER } from "@destack/installation/object";

/** Store a space's main database in the space's own storage, on its volume's one connection. */
export class SpaceDatabaseHost implements DatabaseHost {
    /** The provider code of the spaces' own databases. */
    readonly provider = SPACE_PROVIDER;
    /** Whether provisioning creates nothing outside the store: it answers the space's storage. */
    readonly isPure = true;
    /** The space's one connection, its volume's. */
    readonly #database: DatabaseConnection;
    /** The reference of the space's own storage. */
    readonly #reference: string;
    /** Resolve a reference as the host of the machine's databases does, for local files. */
    readonly resolve?: (reference: string) => string;

    /** Serve a space's own storage on its volume's connection, resolved as the machine's host. */
    constructor(
        database: DatabaseConnection,
        reference: string,
        resolve: ((reference: string) => string) | undefined,
    ) {
        // set the volume's connection and the storage's reference
        this.#database = database;
        this.#reference = reference;

        // resolve as the machine's host does, when it stores local files
        if (resolve !== undefined) {
            this.resolve = resolve;
        }
    }

    /** Point a space's main database at the space's own storage. */
    async provision(_record: ResourceRecord<typeof DatabaseKind>): Promise<{ reference: string }> {
        return { reference: this.#reference };
    }

    /** Drop the database's tables from the space's storage. */
    async destroy(record: ResourceRecord<typeof DatabaseKind>): Promise<void> {
        const opened = await this.open(record, []);
        await opened.migrate([]);
    }

    /** Diff the storage's applied state against the desired states, on the volume's connection. */
    plan(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<Plan> {
        return DatabaseHandle.plan(this.#database, this.#states(desired), record.id);
    }

    /** Apply the reviewed plan to the storage, on the volume's connection. */
    apply(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
        digest: Digest,
    ): Promise<void> {
        return DatabaseHandle.apply(this.#database, this.#states(desired), digest, record.id);
    }

    /** Open the storage's desired tables on the volume's connection, which stays open. */
    async open(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabaseHandle> {
        return DatabaseHandle.open(this.#database, this.#states(desired), record.id);
    }

    /** Take the desired states' tables in the volume's dialect. */
    #states(desired: readonly DatabaseState[]): (readonly TableState[])[] {
        return desired.map((state) => state.tables[this.#database.dialect]);
    }
}
