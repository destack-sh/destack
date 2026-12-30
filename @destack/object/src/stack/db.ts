import {
    CONTROL_TABLES,
    BLOB_TABLES,
    bucket,
    lease,
    type DatabaseDefinition,
    Table,
} from "@destack/db";
import { accessTables } from "@destack/access";
import { subscriptionTable } from "@destack/sync";
import { settlement } from "../method/settlement.ts";
import { claimReservation } from "../claim/reservation.ts";
import { shapeFollower } from "../replica/follower.ts";
import { replicaRequest } from "../replica/request.ts";
import { replicaCaller } from "../replica/caller.ts";
import type { Package } from "../declare/package.ts";
import { ObjectType } from "../object/object.ts";

/** The tables of every store: access, blobs, its control loop, and the replicas it follows. */
export const STORE_TABLES: readonly Table[] = [
    ...accessTables,
    ...BLOB_TABLES,
    ...CONTROL_TABLES,
    shapeFollower,
    replicaRequest,
    replicaCaller,
];

/** The store tables whose rows belong to the serving machine. */
export const STORE_MACHINE_TABLES: readonly Table[] = [
    ...CONTROL_TABLES,
    lease,
    bucket,
    shapeFollower,
    replicaRequest,
    replicaCaller,
    subscriptionTable,
];

/** A method store's tables: its own, settlements, claims and rate limits. */
export const SYSTEM_TABLES: readonly Table[] = [
    ...STORE_TABLES,
    settlement,
    claimReservation,
    lease,
    bucket,
];

/** List a store's tables: system tables, what it serves, follows and needs, and its host's. */
export function tablesOf(store: {
    /** The packages the store serves. */
    readonly packages: readonly Pick<Package, "objects" | "tables">[];
    /** The types the store follows. */
    readonly follows: readonly ObjectType[];
    /** The tables the store's host stores in its database, such as its keys. */
    readonly tables: readonly Table[];
}): Pick<DatabaseDefinition, "tables" | "replicated"> {
    // replicate the followed types, whose rows live at their home even where served here
    const replicated = new Set(store.follows.map((type) => type.table));

    // take the rest: the served packages' durable and event types, their tables and the host's
    const types = store.packages
        .flatMap((handle) => Object.values(handle.objects))
        .filter((declared) => declared instanceof ObjectType);
    const local = Table.affected([
        ...SYSTEM_TABLES,
        ...types
            .filter((type) => type.storage === "durable" || type.storage === "events")
            .flatMap((type) => type.tables),
        ...store.packages.flatMap((handle) => handle.tables),
        ...store.tables,
    ]);

    return {
        tables: [...local].filter((table) => !replicated.has(table)),
        replicated: [...replicated],
    };
}
