import { placement } from "@destack/account/object";
import { identityKey } from "@destack/account/identity";
import { canonicalize, Digest, type Identifier } from "@destack/schema";
import { decisionTables, accessInvitation } from "@destack/access";
import { call, STORE_MACHINE_TABLES, SYSTEM_TABLES } from "@destack/object";
import {
    and,
    Column,
    inArray,
    Order,
    type RecordImage,
    type Row,
    TABLE,
    type Table,
} from "@destack/db";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import { Recipient } from "@destack/identity";
import { Scope, replica, replicaPosition } from "@destack/sync";
import { Replica, Feed } from "@destack/sync/dataflow";
import { type Fence, restore, snapshot, transfer } from "@destack/installation/object";
import type { TransferHandoff } from "./handoff.ts";
import { InstallationError } from "@destack/installation/error";

/** The rows one digest page reads: 5000 rows of about 500 B give a page near 2.5 MB. */
const DIGEST_PAGE_ROWS = 5000;

/** The tables outside a replica's digest. */
const UNDIGESTED_TABLES: ReadonlySet<Table> = new Set([
    transfer.table,
    identityKey,
    ...call.tables,
]);

/** The name of the replicas a transfer's target follows its source's rows through. */
const TRANSFER_REPLICA = "transfer";

/** The tables a machine stores for itself. */
const MACHINE_TABLES: ReadonlySet<Table> = new Set([
    ...STORE_MACHINE_TABLES,
    ...SYSTEM_TABLES.filter(
        (table) => !decisionTables.includes(table) && table !== accessInvitation,
    ),
    snapshot.table,
    restore.table,
    placement.table,
]);

/** A space's move of its database. */
export class TransferReplica {
    /** The space's database on this side of the move. */
    readonly database: DatabaseConnection;
    /** The space moving. */
    readonly spaceId: Identifier<"space">;
    /** The tables with the space's rows, parents before the tables referencing them. */
    readonly tables: readonly Table[];
    /** The space and the scopes below it, whose rows the replica moves. */
    readonly scopes: readonly string[];
    /** The replica the target follows the space's rows through. */
    readonly replica: Replica;

    /** Plan the replica of a space's subtree's rows in the database's tables and the given ones. */
    static async of(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        beside: readonly Table[],
    ): Promise<TransferReplica> {
        // take the tables of the database and the given ones that store the space's rows
        const tables = [...database.tables, ...beside].filter((table) => {
            const scope = table[TABLE].columns["scope"];

            return (
                table[TABLE].storage === "table" &&
                scope !== undefined &&
                scope.definition.schema.safeParse(spaceId).success &&
                !database.replicates(table) &&
                !MACHINE_TABLES.has(table) &&
                table !== transfer.table
            );
        });

        // move the transfers ahead of the rows referencing them when the database has them
        const ordered = database.tables.includes(transfer.table)
            ? [transfer.table, ...tables]
            : tables;

        // replicate the rows of the space and of every scope below it
        const scopes = await Scope.subtree(database.snapshot(), spaceId);

        return new TransferReplica({ database, spaceId, scopes, tables: ordered });
    }

    /** Plan the replica of a space's rows in some tables of a database. */
    constructor(options: {
        readonly database: DatabaseConnection;
        readonly spaceId: Identifier<"space">;
        readonly scopes: readonly string[];
        readonly tables: readonly Table[];
    }) {
        // store the database, the space and the tables with its subtree's rows
        this.database = options.database;
        this.spaceId = options.spaceId;
        this.tables = options.tables;
        this.scopes = options.scopes;
        this.replica = new Replica({
            name: TRANSFER_REPLICA,
            scope: options.spaceId,
            tables: options.tables,
            scopes: new Map(options.tables.map((table) => [table, options.scopes])),
        });
    }

    /** Plan the same replica over a known subtree, such as the one a source fenced. */
    within(scopes: readonly string[]): TransferReplica {
        return new TransferReplica({
            database: this.database,
            spaceId: this.spaceId,
            scopes,
            tables: this.tables,
        });
    }

    /** Follow the space's rows and the replica's registration and position. */
    feed(): Feed {
        return new Feed(this.database, [...this.replica.tables, replica, replicaPosition]);
    }

    /** Apply the source's capture of every column of the space's rows. */
    async capture(
        source: Pick<TransferHandoff, "capture">,
        fenced: Fence,
        recipient: Recipient,
        open: (table: Table, row: Row) => Promise<Row>,
    ): Promise<void> {
        // read the source's capture and apply it
        const pages = source.capture({ spaceId: this.spaceId, recipient: recipient.key });
        let isComplete = false;
        const applied = this.replica.apply(this.database, pages, { open, isHome: () => false });
        for await (const page of applied) {
            isComplete = page.complete;
        }

        // refuse a capture that stopped before its end
        if (!isComplete) {
            throw InstallationError.of(
                "CAPTURE_UNAVAILABLE",
                "space capture is unavailable: stopped before its end",
            );
        }

        // verify the rows
        const digest = await TransferReplica.digest(
            this.database,
            this.digestTables(),
            this.scopes,
        );
        if (digest !== fenced.digest) {
            throw InstallationError.of(
                "REPLICA_BLOCKED",
                "cannot finish the transfer: this space's replica differs from its fenced source",
            );
        }
    }

    /** Promote the replicated rows unless already promoted. */
    async promote(transaction: Transaction): Promise<void> {
        if (await this.replica.isRecorded(transaction.view())) {
            await this.replica.promote(transaction);
        }
    }

    /** Rewrite a row of a takeover outside methods: a moved resource's, or its own restore. */
    async rewrite<Rewritten extends Table>(
        transaction: Transaction,
        table: Rewritten,
        before: RecordImage<Rewritten>,
        after: RecordImage<Rewritten> | null,
    ): Promise<void> {
        await transaction.write({ table, before, after });
    }

    /** Delete the space's subtree's rows children first, as the replica wrote them. */
    async delete(): Promise<void> {
        const { scopes } = this;
        await this.database.transaction(
            async (transaction) => {
                await transaction.log.asReplica(async () => {
                    for (const table of this.tables.toReversed()) {
                        const scope = table[TABLE].column("scope");
                        await transaction.delete(table).where(inArray(scope, scopes));
                    }
                });
            },
            { constraints: "deferred" },
        );
    }

    /** List the tables the digest covers: those that store the space's rows alike on both sides. */
    digestTables(): Table[] {
        return this.tables
            .filter((table) => !UNDIGESTED_TABLES.has(table))
            .map((table) => table[TABLE].ciphertext);
    }

    /** Digest the values of a subtree's rows that differ from their defaults. */
    static async digest(
        database: DatabaseConnection,
        tables: readonly Table[],
        scopes: readonly string[],
    ): Promise<Digest> {
        // order the tables by name
        const { dialect } = database;
        const { crypto } = database.state.environment;
        const pages: string[] = [];
        const ordered = tables.toSorted((left, right) =>
            left[TABLE].sqlName < right[TABLE].sqlName ? -1 : 1,
        );

        // digest each table's rows of the subtree
        for (const table of ordered) {
            // write the default of each column that a row may leave out
            const defaults = new Map(
                table[TABLE].entries.flatMap(([property, { definition }]) =>
                    definition.default === undefined && !definition.nullable
                        ? []
                        : [
                              [
                                  property,
                                  Column.literal(definition, definition.default ?? null, dialect),
                              ] as const,
                          ],
                ),
            );

            // read the rows by page in key order
            const order = Order.complete([], table);
            const inSpace = inArray(table[TABLE].column("scope"), scopes);
            let last: Row | undefined;
            do {
                // read the next page of the space's rows in key order
                const rows = await database
                    .select()
                    .from(table)
                    .where(and(inSpace, last && Order.after(order, table, last)))
                    .orderBy(...Order.render(order, table))
                    .limit(DIGEST_PAGE_ROWS);
                last = rows.length === DIGEST_PAGE_ROWS ? rows.at(-1) : undefined;

                // add the digest of the page's values that differ from their defaults
                if (rows.length > 0) {
                    const values = rows.map((row) => {
                        const differing: Row = Object.fromEntries(
                            table[TABLE].entries.flatMap(([property, { definition }]) => {
                                const value = row[property] ?? null;
                                const literal = Column.literal(definition, value, dialect);

                                return literal === defaults.get(property)
                                    ? []
                                    : [[property, value] as const];
                            }),
                        );

                        return table[TABLE].encode(differing);
                    });
                    pages.push(
                        await Digest.of(canonicalize([table[TABLE].sqlName, values]), crypto),
                    );
                }
            } while (last !== undefined);
        }

        return Digest.of(pages.join(""), crypto);
    }
}
