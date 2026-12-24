import type { DatabaseKind, DatabaseState } from "@destack/db";
import {
    type DatabaseConnection,
    DatabaseHandle,
    type DatabaseHost,
    type DatabasePlan,
} from "@destack/db/database";
import type { ResourceRecord } from "@destack/resource";
import { SPACE_PROVIDER } from "@destack/installation/object";
import type { JsonObject } from "@destack/schema";
import { ReleaseTypes, SpaceStorage } from "./storage.ts";

/** Store a space's main database in the space's own storage, on its volume's one connection. */
export class SpaceDatabaseHost implements DatabaseHost {
    /** The provider code of the spaces' own databases. */
    readonly provider = SPACE_PROVIDER;
    /** The space's one connection, its volume's. */
    readonly #database: DatabaseConnection;
    /** The reference of the space's own storage. */
    readonly #reference: string;
    /** The storage of the spaces. */
    readonly #storage: SpaceStorage;
    /** Resolve a reference as the host of the machine's databases does, for local files. */
    readonly resolve?: (reference: string) => string;

    /** Serve a space's own storage on its volume's connection, resolved as the machine's host. */
    constructor(
        database: DatabaseConnection,
        reference: string,
        resolve: ((reference: string) => string) | undefined,
        storage: SpaceStorage,
    ) {
        // set the connection, reference and storage
        this.#database = database;
        this.#reference = reference;
        this.#storage = storage;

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

    /** Describe the tables a stored state requires. */
    parse(stored: JsonObject): DatabaseState {
        return SpaceStorage.describe(this.#storage, ReleaseTypes.parse(stored));
    }

    /** Diff the storage's applied state against the desired states, on the volume's connection. */
    plan(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabasePlan> {
        return DatabaseHandle.plan(
            this.#database,
            SpaceStorage.tables(this.#storage, desired, this.#database),
            record.id,
        );
    }

    /** Apply a plan to the storage, refusing a stale plan. */
    apply(
        record: ResourceRecord<typeof DatabaseKind>,
        _desired: readonly DatabaseState[],
        plan: DatabasePlan,
    ): Promise<void> {
        return this.#database.apply(plan, record.id, record.scope);
    }

    /** Open the storage's desired tables on the volume's connection, which stays open. */
    async open(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabaseHandle> {
        return DatabaseHandle.open(
            this.#database,
            SpaceStorage.tables(this.#storage, desired, this.#database),
            record.id,
            record.scope,
        );
    }
}
