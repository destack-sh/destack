import type { Scalar, SelectRecord, Table, RelationalQueryBuilder } from "@destack/db";
import type { PermissionReference, Decision } from "@destack/access";
import type { JsonObject, JsonValue } from "@destack/schema";
import type * as sync from "@destack/sync";
import type { EventRequest, ExpandRequest, LookupRequest } from "../handler/record.ts";
import type { BranchEntry } from "../branch/entry.ts";
import type { BranchWrite } from "../branch/write.ts";

/** The columns a read returns: the logged ones, or every one with the sensitive ones. */
export type ReadColumns = "logged" | "all";

/** The values of some of an object's rollups, by name. */
export type RollupRow = Readonly<Record<string, Scalar>>;

/** Compute declared rollups of a type's objects by their identifiers, in the objects' order. */
export type RollupReader = (
    table: Table,
    names: readonly string[],
    ids: readonly string[],
) => Promise<readonly RollupRow[]>;

/** A hook's session with its store in its mutation: reads, decisions, sends and positions. */
export interface Session {
    /** Read a table's logged records in the mutation. */
    readonly read: <Definition extends Table>(
        table: Definition,
    ) => RelationalQueryBuilder<Definition>;
    /** Read the whole records of a type of the hook's package in the mutation. */
    readonly reveal: <Definition extends Table>(
        table: Definition,
    ) => RelationalQueryBuilder<Definition, SelectRecord<Definition>>;
    /** Compute declared rollups of a type's objects in the mutation, in the objects' order. */
    readonly rollups: RollupReader;
    /** Read events of a type of the hook's package, answered as JSON. */
    readonly events: (table: Table, read: EventRequest) => Promise<JsonValue>;
    /** Decide whether the hook's caller has a permission on an object. */
    readonly check: (
        permission: PermissionReference,
        target: sync.ObjectReference,
    ) => Promise<Decision>;
    /** List which of some objects of a type the hook's caller has a permission on. */
    readonly filter: (
        table: Table,
        permission: string,
        ids: readonly string[],
    ) => Promise<readonly string[]>;
    /** Require the hook's caller to have a permission on an object. */
    readonly require: (
        permission: PermissionReference,
        target: sync.ObjectReference,
    ) => Promise<void>;
    /** List a page of the subjects of a type with a permission on an object. */
    readonly lookup: (request: LookupRequest) => Promise<readonly sync.Subject[]>;
    /** List a page of the principals in a subject set. */
    readonly expand: (request: ExpandRequest) => Promise<readonly sync.Subject[]>;
    /** Run calls as their authors over some rows and undo them, answering the rows they change. */
    readonly rehearse: (
        over: readonly BranchWrite[],
        calls: readonly BranchEntry[],
    ) => Promise<readonly BranchWrite[]>;
    /** Update the hook's target in the mutation, answering its row. */
    readonly update: (changes: JsonObject) => Promise<JsonObject>;
    /** Remove the hook's target in the mutation. */
    readonly remove: () => Promise<void>;
    /** Take the position of the mutation's next derived identifier. */
    readonly takePosition: () => Promise<number>;
}
