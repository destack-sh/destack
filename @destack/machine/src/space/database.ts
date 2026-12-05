import type { DatabaseKind } from "@destack/db";
import { type DatabaseConnection, DatabaseHandle, type DatabaseHost } from "@destack/db/database";
import type { ResourceRecord } from "@destack/resource";
import { SPACE_PROVIDER } from "@destack/installation/object";

// TODO #Architecture: open, snapshot, restore and destroy of the space's database still connect
//  by reference through the machine's host, a second owner beside the volume's connection
/** Store a space's main database in the space's own storage, on its volume's one connection. */
export class SpaceDatabaseHost implements DatabaseHost {
    /** The provider code of the spaces' own databases. */
    readonly provider = SPACE_PROVIDER;
    /** Whether provisioning creates nothing outside the store: it answers the space's storage. */
    readonly isPure = true;
    /** The host of the machine's databases, one per reference. */
    readonly #host: DatabaseHost;
    /** The space's one connection, its volume's. */
    readonly #database: DatabaseConnection;
    /** The reference of the space's own storage. */
    readonly #reference: string;
    /** Resolve a reference as the host of the machine's databases does, for local files. */
    readonly resolve?: (reference: string) => string;

    /** Serve a space's own storage on its volume's connection, beside a host of the machine's. */
    constructor(host: DatabaseHost, database: DatabaseConnection, reference: string) {
        // set the machine's host, the volume's connection and the storage's reference
        this.#host = host;
        this.#database = database;
        this.#reference = reference;

        // resolve as the host does, when it stores local files
        if (host.resolve !== undefined) {
            this.resolve = host.resolve;
        }
    }

    /** Point a space's main database at the space's own storage. */
    async provision(_record: ResourceRecord<typeof DatabaseKind>): Promise<{ reference: string }> {
        return { reference: this.#reference };
    }

    /** Drop the database's tables from the space's storage. */
    async destroy(record: ResourceRecord<typeof DatabaseKind>): Promise<void> {
        // drop the tables the database applied
        const opened = await this.open(record, []);
        try {
            await opened.migrate([]);
        } finally {
            await opened.close();
        }
    }

    /** Diff the storage's applied state against the desired states, on the volume's connection. */
    plan(...[record, desired]: Parameters<DatabaseHost["plan"]>): ReturnType<DatabaseHost["plan"]> {
        const { dialect } = this.#database;

        return DatabaseHandle.plan(
            this.#database,
            desired.map((state) => state.tables[dialect]),
            record.id,
        );
    }

    /** Apply the reviewed plan to the storage, on the volume's connection. */
    apply(
        ...[record, desired, digest]: Parameters<DatabaseHost["apply"]>
    ): ReturnType<DatabaseHost["apply"]> {
        const { dialect } = this.#database;

        return DatabaseHandle.apply(
            this.#database,
            desired.map((state) => state.tables[dialect]),
            digest,
            record.id,
        );
    }

    /** Open the storage's desired tables. */
    open(...open: Parameters<DatabaseHost["open"]>): ReturnType<DatabaseHost["open"]> {
        return this.#host.open(...open);
    }

    /** Copy the storage's rows into a content store. */
    snapshot(
        ...replica: Parameters<DatabaseHost["snapshot"]>
    ): ReturnType<DatabaseHost["snapshot"]> {
        return this.#host.snapshot(...replica);
    }

    /** Restore a copy's rows into the storage. */
    restore(...replica: Parameters<DatabaseHost["restore"]>): ReturnType<DatabaseHost["restore"]> {
        return this.#host.restore(...replica);
    }
}
