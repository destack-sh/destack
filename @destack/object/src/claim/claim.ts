import { ObjectError } from "../error/error.ts";
import {
    and,
    check,
    DatabaseError,
    defineTable,
    eq,
    Expression,
    index,
    inArray,
    integer,
    ne,
    or,
    type Condition,
    type RowImage,
    TABLE,
    text,
    uniqueIndex,
    type Row,
    type SQL,
    combine,
    textEnum,
    type RelationalQueryBuilder,
} from "@destack/db";
import type { DatabaseConnection, Snapshot, Transaction } from "@destack/db/database";
import {
    canonicalize,
    Identifier,
    nth,
    type UuidEnvironment,
    present,
    schema,
} from "@destack/schema";
import { Scope } from "@destack/sync";

import { ObjectKey, ObjectType, type ObjectIndex } from "../object/object.ts";
import { ObjectTable } from "../object/table.ts";

/** How long a reservation waits for its write to commit: a minute, above any write. */
export const RESERVATION_MILLISECONDS = 60_000;

/** The state of an object's committed names: active, or trashed while the object is trashed. */
export const ClaimState = schema.enum(["active", "trashed"]);
/** The state an object's committed names take. */
export type ClaimState = schema.Infer<typeof ClaimState>;

/** The states of a claim: pending until its write commits, its object's, or former. */
const CLAIM_STATES = ["pending", ...ClaimState.options, "former"] as const;

/** A name an object claims in a unique index across databases. */
const claim = schema.object({
    /** The index: the type's package, type and index name, or a shared namespace. */
    index: schema.string().min(1),
    /** The indexed values, with the scope they are unique within, as canonical JSON. */
    key: schema.string(),
    /** The package of the claiming object's type. */
    packageId: schema.string().min(1),
    /** The object claiming the name. */
    objectId: schema.string().min(1),
    /** The scope of the object, whose copies in other scopes claim names of their own. */
    objectScope: schema.string().min(1),
    /** The owner scope of the name: the object's scope, or its owner's for an object with one. */
    owner: schema.string().min(1),
});

/** The object a name resolves to, the name's owner scope, and whether the name is former. */
export const ClaimOwner = claim.pick({ objectId: true, objectScope: true, owner: true }).extend({
    /** Whether the object holds the name now, or held it before a rename. */
    state: schema.enum(["active", "former"]),
});
/** The object an active name resolves to, with the owner scope of the name. */
export type ClaimOwner = schema.Infer<typeof ClaimOwner>;

/** The answer of a claim call writing names: the names other objects claim. */
export const ClaimRefusal = schema.object({
    /** The names other objects claim. */
    refused: schema.array(claim),
});
/** The answer of a claim call writing names: the names other objects claim. */
export type ClaimRefusal = schema.Infer<typeof ClaimRefusal>;

/** The lookup of the objects active names resolve to. */
export interface ClaimLookup {
    /** Find the objects active keys of one index resolve to, by key. */
    readonly resolve: (names: {
        readonly index: string;
        readonly keys: readonly string[];
    }) => Promise<ReadonlyMap<string, ClaimOwner>>;
}

/** The lookups of the objects active names resolve to. */
export const ClaimLookup = {
    /** Look names up in a reader of the claims. */
    of(claims: RelationalQueryBuilder<typeof claimTable>): ClaimLookup {
        return { resolve: (names) => Claim.resolve(claims, names) };
    },
};

/** A name an object claims in a unique index across databases, with the keying verbs. */
export const Claim = Object.assign(claim, {
    /** Read the index of a type's unique index: its shared namespace, or the type's index. */
    index(type: ObjectType, name: string): string {
        const declared = present(type.indexes[name], `the index ${name} of ${type.name}`);

        return ObjectTable.indexName(type.policy.definition.packageId, type.name, name, declared);
    },

    /** Read a claim's indexed values from its key, without the scope it is unique within. */
    values(claimed: Pick<Claim, "key">): unknown[] {
        return schema.array(schema.unknown()).parse(JSON.parse(claimed.key)).slice(1);
    },

    /** Key values in one of a type's indexes, within the scope the index is unique across. */
    key(
        type: ObjectType,
        name: string,
        values: readonly unknown[],
        scope?: string,
    ): Pick<Claim, "index" | "key"> {
        // require the index and a needed scope
        const declared = type.indexes[name];
        if (declared === undefined) {
            throw new TypeError(`object ${type.name} has no index '${name}'`);
        }
        const within = declared.across() instanceof ObjectType ? scope : Scope.universe.id;
        if (within === undefined) {
            throw new TypeError(`index '${name}' of ${type.name} needs a scope`);
        }

        return { index: Claim.index(type, name), key: keyOf(declared, within, values) };
    },

    /** Report whether a type's key is unique across the universe, such as an account's `@ada`. */
    isUniversal(type: ObjectType): boolean {
        return universalIndex(type) !== undefined;
    },

    /**
     * Find the object of a universe-wide name, such as `@ada` or `@ada/tasks`.
     *
     * Each segment of the name is one indexed field.
     * A reference segment is the referenced object's own name.
     */
    async identify(
        type: ObjectType,
        claims: ClaimLookup,
        handle: string,
    ): Promise<ClaimHolder | undefined> {
        // require the universe-wide index of the type's key
        const name = universalIndex(type);
        if (name === undefined) {
            throw new TypeError(`object ${type.name} has no universe-wide key`);
        }

        // split the name per indexed field
        const fields = present(type.indexes[name], `the index ${name}`).on;
        const segments = handle.split("/");
        if (!handle.startsWith("@") || segments.length !== fields.length) {
            return undefined;
        }

        // read each segment, a reference as its type's name
        const values = await Promise.all(
            fields.map(async (field, position) => {
                // take the field's segment and its reference target
                const segment = nth(segments, position);
                const target = type.fields[field]?.target?.();
                if (target === undefined) {
                    return position === 0 ? segment.slice(1) : segment;
                }

                return (await Claim.identify(target, claims, segment))?.id;
            }),
        );

        // find the claimed object
        return values.includes(undefined) ? undefined : Claim.lookup(type, claims, name, values);
    },

    /** Read the owner scope of a row's names: its owner's when it has one, else its scope. */
    owning(type: ObjectType, row: Row): string {
        const column = type.ownerColumn;

        return column === undefined
            ? ObjectKey.parse(row).scope
            : schema.string().parse(row[column]);
    },

    /** List the columns storing an index's values, a reference's by its key column. */
    columns(type: ObjectType, declared: ObjectIndex): string[] {
        const { composites } = type.table[TABLE];

        return declared.on.map((field) => composites[field]?.keyColumn ?? field);
    },

    /** List the names a row claims in its type's indexes, with enclosing scopes from a snapshot. */
    async list(type: ObjectType, row: Row, snapshot: Snapshot): Promise<Claim[]> {
        // record the names under the row's owner, or under its scope
        const { scope, id } = ObjectKey.parse(row);
        const owner = Claim.owning(type, row);

        // key each index the row has every value of
        const claims: Claim[] = [];
        for (const [name, declared] of Object.entries(type.indexes)) {
            // skip rows missing a value
            const values = Claim.columns(type, declared).map((column) => row[column]);
            if (values.some((value) => value === null || value === undefined)) {
                continue;
            }

            // key the values within the scope the index is unique across
            const within = await Claim.enclosingScope(type, declared.across, scope, snapshot);
            claims.push({
                index: Claim.index(type, name),
                key: keyOf(declared, within, values),
                packageId: type.policy.definition.packageId,
                objectId: id,
                objectScope: scope,
                owner,
            });
        }

        return claims;
    },

    /** Look up a type's object claiming values in an index, with the scope of the name. */
    async lookup(
        type: ObjectType,
        claims: ClaimLookup,
        name: string,
        values: readonly unknown[],
        scope?: string,
    ): Promise<ClaimHolder | undefined> {
        const [found] = await Claim.matching(type, claims, name, [values], scope);

        return found;
    },

    /** List the claims matching candidate values in an index, in candidate order. */
    async matching(
        type: ObjectType,
        claims: ClaimLookup,
        name: string,
        candidates: readonly (readonly unknown[])[],
        scope?: string,
    ): Promise<ClaimHolder[]> {
        // key every candidate, then find their owners at once
        const keyed = candidates.map((values) => Claim.key(type, name, values, scope));
        const named = Claim.index(type, name);
        const owners = await claims.resolve({ index: named, keys: keyed.map((each) => each.key) });

        // list the candidates an object claims
        return keyed.flatMap((each) => {
            const owner = owners.get(each.key);

            return owner === undefined
                ? []
                : [{ scope: owner.owner, id: owner.objectId, state: owner.state }];
        });
    },

    /** Reserve an object's names until its write commits, returning the names others claim. */
    async reserve(
        database: DatabaseConnection,
        claimant: Claimant,
        requestId: string,
        now: number,
        environment: UuidEnvironment,
    ): Promise<Claim[]> {
        // refuse the names other objects claim before writing any
        Claimant.require(claimant);
        const found = await Claim.owners(database, claimant.claims);
        const claimed = ClaimKey.refused(claimant.claims, found);
        if (claimed.length > 0) {
            return claimed;
        }

        // skip the names the same object claims in another scope
        const own = claimant.claims.filter((entry) => !ClaimKey.isCopied(entry, found));

        // free the names other objects held before a rename, then insert the names pending for a minute
        await Claim.free(database, claimant);
        const expiresAt = now + RESERVATION_MILLISECONDS;
        const inserted =
            own.length === 0
                ? []
                : await database
                      .insert(claimTable)
                      .values(
                          own.map((entry) => ({
                              ...entry,
                              id: Identifier.create("claim", environment),
                              scope: Scope.universe.id,
                              state: "pending" as const,
                              requestId,
                              expiresAt,
                          })),
                      )
                      .onConflictDoNothing()
                      .returning({ index: claimTable.index, key: claimTable.key });
        const existing = ClaimKey.missing(own, inserted);

        // refuse the names a concurrent write took meanwhile
        return existing.length === 0
            ? []
            : ClaimKey.refused(existing, await Claim.owners(database, existing));
    },

    /** Settle a committed write's names and release the names its object dropped. */
    async confirm(
        database: DatabaseConnection,
        claimant: Claimant,
        requestId: string,
    ): Promise<void> {
        // settle the request's pending names and the names the object claimed already
        Claimant.require(claimant);
        const settled = or(ne(claimTable.state, "pending"), eq(claimTable.requestId, requestId));
        await Promise.all([
            Claim.settle(database, claimant, settled),
            Claim.drop(database, claimant),
        ]);
    },

    /** Release an object's names a request with a failed write reserved. */
    async release(
        database: DatabaseConnection,
        object: ClaimantObject,
        requestId: string,
    ): Promise<void> {
        await database
            .delete(claimTable)
            .where(
                and(
                    eq(claimTable.requestId, requestId),
                    Claim.condition(object),
                    eq(claimTable.state, "pending"),
                ),
            );
    },

    /** Replace an object's names after an unreserved write, returning the names others claim. */
    async replace(
        database: DatabaseConnection,
        claimant: Claimant,
        environment: UuidEnvironment,
    ): Promise<Claim[]> {
        // refuse the names other objects claim before writing any
        Claimant.require(claimant);
        const found = await Claim.owners(database, claimant.claims);
        const refused = ClaimKey.refused(claimant.claims, found);
        if (refused.length > 0) {
            return refused;
        }

        // free the names other objects held before a rename
        await Claim.free(database, claimant);

        // insert the new names, settle the object's names and release those it dropped, in one round trip
        const fresh = claimant.claims.filter((entry) => !found.has(ClaimKey.of(entry)));
        const inserting =
            fresh.length === 0
                ? []
                : database
                      .insert(claimTable)
                      .values(
                          fresh.map((entry) => ({
                              ...entry,
                              id: Identifier.create("claim", environment),
                              scope: Scope.universe.id,
                              state: claimant.state,
                              requestId: null,
                              expiresAt: null,
                          })),
                      )
                      .onConflictDoNothing()
                      .returning({ index: claimTable.index, key: claimTable.key });
        const [inserted] = await Promise.all([
            inserting,
            Claim.settle(database, claimant, undefined),
            Claim.drop(database, claimant),
        ]);

        // refuse a name a concurrent write took as a lost race
        if (ClaimKey.missing(fresh, inserted).length > 0) {
            throw DatabaseError.of(
                "UPDATE_CONFLICT",
                "cannot claim the name: another write claimed it meanwhile",
            );
        }

        return [];
    },

    /** Find the object a name resolves to, now or before a rename, none for a free name. */
    async owner(
        claims: RelationalQueryBuilder<typeof claimTable>,
        name: Pick<Claim, "index" | "key">,
    ): Promise<ClaimOwner | undefined> {
        const found = await claims.findFirst({
            where: { index: name.index, key: name.key, state: { in: [...RESOLVED] } },
        });

        return found === undefined ? undefined : Claim.holder(found);
    },

    /** Find the objects keys of one index resolve to, now or before a rename, in one read. */
    async resolve(
        claims: RelationalQueryBuilder<typeof claimTable>,
        names: { readonly index: string; readonly keys: readonly string[] },
    ): Promise<ReadonlyMap<string, ClaimOwner>> {
        const rows = await claims.findMany({
            where: {
                index: names.index,
                key: { in: [...names.keys] },
                state: { in: [...RESOLVED] },
            },
        });

        return new Map(rows.map((row) => [row.key, Claim.holder(row)]));
    },

    /** Read the object a resolved claim row names, and whether the name is former. */
    holder({
        objectId,
        objectScope,
        owner,
        state,
    }: Pick<
        RowImage<typeof claimTable>,
        "objectId" | "objectScope" | "owner" | "state"
    >): ClaimOwner {
        return { objectId, objectScope, owner, state: RESOLVED_STATE.parse(state) };
    },

    /** Match the claims of one object. */
    condition({ objectId, objectScope, owner }: ClaimantObject): SQL {
        const conditions = [
            eq(claimTable.objectId, objectId),
            eq(claimTable.objectScope, objectScope),
            eq(claimTable.owner, owner),
        ];

        return combine(conditions, "AND");
    },

    /** List the keys of one index some object claims, active, trashed or reserved, in one read. */
    async claimed(
        claims: RelationalQueryBuilder<typeof claimTable>,
        names: { readonly index: string; readonly keys: readonly string[] },
    ): Promise<ReadonlySet<string>> {
        const rows = await claims.findMany({
            where: { index: names.index, key: { in: [...names.keys] }, state: { ne: "former" } },
        });

        return new Set(rows.map((row) => row.key));
    },

    /** Read the objects that claim some names and the names' owner scopes, by claim key. */
    async owners(
        database: DatabaseConnection,
        claims: readonly Claim[],
    ): Promise<Map<string, Omit<Claim, "packageId">>> {
        // read nothing for no names
        if (claims.length === 0) {
            return new Map();
        }

        // read the owners of the names in one read, leaving out others' former names, which are free
        const rows = await database
            .select({
                index: claimTable.index,
                key: claimTable.key,
                objectId: claimTable.objectId,
                objectScope: claimTable.objectScope,
                owner: claimTable.owner,
            })
            .from(claimTable)
            .where(
                combine(
                    claims.map((entry) =>
                        and(
                            eq(claimTable.index, entry.index),
                            eq(claimTable.key, entry.key),
                            or(
                                ne(claimTable.state, "former"),
                                eq(claimTable.objectId, entry.objectId),
                            ),
                        ),
                    ),
                    "OR",
                ),
            );

        return new Map(rows.map((row) => [ClaimKey.of(row), row]));
    },

    /** Require some names to be their objects' own, failing for now while one has no claim yet. */
    async require(database: DatabaseConnection, claims: readonly Claim[]): Promise<void> {
        // refuse a name of another object or owner
        const owners = await Claim.owners(database, claims);
        const other = claims.find((entry) => {
            const owner = owners.get(ClaimKey.of(entry));

            return (
                owner !== undefined &&
                (owner.objectId !== entry.objectId ||
                    owner.objectScope !== entry.objectScope ||
                    owner.owner !== entry.owner)
            );
        });
        if (other !== undefined) {
            const name = Claim.values(other).join(" ");
            throw ObjectError.of("NAME_EXISTS", `name '${name}' already exists`);
        }

        // fail for now until the name's claim arrives
        const [missing] = ClaimKey.missing(claims, [...owners.values()]);
        if (missing !== undefined) {
            const name = Claim.values(missing).join(" ");
            throw ObjectError.of(
                "CLAIM_UNAVAILABLE",
                `claim of '${name}' is unavailable: not written yet`,
            );
        }
    },

    /** Settle the names an object claims in its state, those a condition selects when given. */
    async settle(
        database: DatabaseConnection,
        object: Claimant,
        settling: SQL | undefined,
    ): Promise<void> {
        // settle nothing for an object claiming no names
        if (object.claims.length === 0) {
            return;
        }

        // settle the names it claims, a former one it claims again among them
        await database
            .update(claimTable)
            .set({ state: object.state, requestId: null, expiresAt: null })
            .where(
                and(
                    Claim.condition(object),
                    settling,
                    combine(
                        object.claims.map((entry) =>
                            and(eq(claimTable.index, entry.index), eq(claimTable.key, entry.key)),
                        ),
                        "OR",
                    ),
                ),
            );
    },

    /** Keep a renamed object's replaced names as former, releasing its other dropped names. */
    async drop(database: DatabaseConnection, object: Claimant): Promise<void> {
        // skip a type without indexes
        if (object.indexes.length === 0) {
            return;
        }

        // select the object's names other than those it claims
        const dropped = and(
            inArray(claimTable.index, [...object.indexes]),
            Claim.condition(object),
            ...object.claims.map((entry) =>
                or(ne(claimTable.index, entry.index), ne(claimTable.key, entry.key)),
            ),
        );

        // keep the names another name of the same index replaced as former where the index keeps them
        const renamed = [...new Set(object.claims.map((entry) => entry.index))].filter((each) =>
            object.formerIndexes.includes(each),
        );
        const unrenamed = object.indexes.filter((each) => !renamed.includes(each));
        if (object.isRemoved || renamed.length === 0) {
            await database.delete(claimTable).where(dropped);
        } else {
            await Promise.all([
                database
                    .delete(claimTable)
                    .where(
                        and(
                            dropped,
                            or(
                                eq(claimTable.state, "pending"),
                                unrenamed.length === 0
                                    ? undefined
                                    : inArray(claimTable.index, unrenamed),
                            ),
                        ),
                    ),
                database
                    .update(claimTable)
                    .set({ state: "former" })
                    .where(
                        and(
                            dropped,
                            ne(claimTable.state, "pending"),
                            inArray(claimTable.index, renamed),
                        ),
                    ),
            ]);
        }
    },

    /** Release the former names of other objects that an object now claims. */
    async free(database: DatabaseConnection, object: Claimant): Promise<void> {
        // free nothing for an object claiming no names
        if (object.claims.length === 0) {
            return;
        }

        // delete the claimed names others hold as former
        await database.delete(claimTable).where(
            and(
                eq(claimTable.state, "former"),
                ne(claimTable.objectId, object.objectId),
                combine(
                    object.claims.map((entry) =>
                        and(eq(claimTable.index, entry.index), eq(claimTable.key, entry.key)),
                    ),
                    "OR",
                ),
            ),
        );
    },

    /** Find the scope an index is unique across, from the scope an object lives in. */
    async enclosingScope(
        type: ObjectType,
        across: ObjectIndex["across"],
        scope: string,
        snapshot: Snapshot,
    ): Promise<string> {
        // key universe-wide indexes by the universe, and indexes across the object's scope by it
        const enclosingType = across();
        if (!(enclosingType instanceof ObjectType)) {
            return Scope.universe.id;
        } else if (enclosingType.same(type.ancestors[0])) {
            return scope;
        }

        // find the enclosing scope of the declared type
        const { packageId, name } = enclosingType.policy.definition;
        const chain = await Scope.chain(snapshot, scope);
        const enclosing = chain.find(
            (link) => link.object.packageId === packageId && link.object.type === name,
        );
        if (enclosing === undefined) {
            throw ObjectError.of(
                "ENCLOSING_SCOPE_BLOCKED",
                `cannot claim in scope '${scope}': missing enclosing '${name}'`,
            );
        }

        return enclosing.object.id;
    },

    /** Decide whether a row has a value in a column its type may lack, such as a deletion. */
    isSet(row: Row, column: string): boolean {
        return row[column] !== undefined && row[column] !== null;
    },
});

/** The claim states a name resolves in: held now, or before a rename. */
const RESOLVED = ["active", "former"] as const;

/** The claim state a name resolves in. */
const RESOLVED_STATE = schema.enum(RESOLVED);

/** The object a name resolves to: owner scope, identifier, and whether the name is former. */
export interface ClaimHolder {
    /** The owner scope of the name. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
    /** Whether the object holds the name now, or held it before a rename. */
    readonly state: "active" | "former";
}

/** A condition over the claims a database has. */
export type ClaimCondition = Condition<RowImage<typeof claimTable>>;

/** A name an object claims in a unique index across databases. */
export type Claim = schema.Infer<typeof claim>;

/** An object and the names it claims in its type's indexes after a write. */
const claimant = schema.object({
    /** The indexes the object's type declares. */
    indexes: schema.array(schema.string().min(1)),
    /** The object. */
    objectId: schema.string().min(1),
    /** The scope of the object. */
    objectScope: schema.string().min(1),
    /** The owner scope of the object's names. */
    owner: schema.string().min(1),
    /** The names it claims. */
    claims: schema.array(claim),
    /** The state its names take. */
    state: ClaimState,
    /** The indexes whose renamed names stay resolving to the object as former. */
    formerIndexes: schema.array(schema.string().min(1)),
    /** Whether the object is gone, releasing every name it held, former ones too. */
    isRemoved: schema.boolean(),
});
/** An object and its claimed names after a write, with the verbs reading them. */
export const Claimant = Object.assign(claimant, {
    /** Read an object's claimed names after a write: active, trashed, or none once purged. */
    async of(
        type: ObjectType,
        object: ClaimantObject,
        row: Row | undefined,
        snapshot: Snapshot,
    ): Promise<Claimant> {
        const isGone = row === undefined || Claim.isSet(row, "purgedAt");

        return {
            indexes: Object.keys(type.indexes).map((name) => Claim.index(type, name)),
            formerIndexes: Object.entries(type.indexes)
                .filter(([, declared]) => declared.renamed === "former")
                .map(([name]) => Claim.index(type, name)),
            ...object,
            claims: isGone ? [] : await Claim.list(type, row, snapshot),
            state: row !== undefined && Claim.isSet(row, "deletedAt") ? "trashed" : "active",
            isRemoved: isGone,
        };
    },

    /** Read the claiming object of a row. */
    object(type: ObjectType, row: Row): ClaimantObject {
        const { scope, id } = ObjectKey.parse(row);

        return { objectId: id, objectScope: scope, owner: Claim.owning(type, row) };
    },

    /** Read the names of each object whose names a transaction changed, by its last image. */
    async written(transaction: Transaction, types: readonly ObjectType[]): Promise<Claimant[]> {
        // take the last image of each written object whose names changed
        const indexed = types.filter((type) => Object.keys(type.indexes).length > 0);
        const byTable = new Map(indexed.map((type) => [type.table[TABLE].sqlName, type]));
        const written = transaction.changes.changes.flatMap((change) => {
            const type = byTable.get(change.table[TABLE].sqlName);
            const image = present(change.after ?? change.before, "the row a change writes");

            return type === undefined || !Claimant.isRenaming(type, change.before, change.after)
                ? []
                : [{ type, image, row: change.after ?? undefined }];
        });

        // read each object's names once
        const snapshot = transaction.view();
        const claimants: Claimant[] = [];
        for (const { type, image, row } of written) {
            claimants.push(await Claimant.of(type, Claimant.object(type, image), row, snapshot));
        }

        return claimants;
    },

    /** Decide whether a write changes what an object claims: its names, owner, trash or purge. */
    isRenaming(type: ObjectType, before: Row | null, after: Row | null): boolean {
        // claim or release every name of a created or removed row
        if (before === null || after === null) {
            return true;
        }

        // compare the indexed values, the owner and scope, and whether the row is trashed or purged
        const columns = Object.values(type.indexes).flatMap((declared) =>
            Claim.columns(type, declared),
        );
        const claimed = (row: Row) =>
            canonicalize([
                ...columns.map((column) => row[column] ?? null),
                Claim.owning(type, row),
                ObjectKey.parse(row).scope,
                Claim.isSet(row, "deletedAt"),
                Claim.isSet(row, "purgedAt"),
            ]);

        return claimed(before) !== claimed(after);
    },

    /** Refuse a claimant with a name of another object, scope or owner. */
    require(claimed: Claimant): void {
        const stranger = claimed.claims.find(
            (entry) =>
                entry.objectId !== claimed.objectId ||
                entry.objectScope !== claimed.objectScope ||
                entry.owner !== claimed.owner,
        );
        if (stranger !== undefined) {
            throw ObjectError.of(
                "CLAIM_INVALID",
                `claim ${stranger.index} is invalid: not a name of '${claimed.objectId}' in '${claimed.owner}'`,
            );
        }
    },
});
/** An object and the names it claims in its type's indexes after a write. */
export type Claimant = schema.Infer<typeof claimant>;

/** An object that claims names, and the owner scope of its names. */
export type ClaimantObject = Pick<Claimant, "objectId" | "objectScope" | "owner">;

/** Every claimed name: pending during its write, trashed with its object, else active. */
export const claimTable = defineTable(
    "claim",
    {
        /** The claim's identifier. */
        id: text("id").notNull(),
        /** The universe, where every claim lives. */
        scope: text("scope").notNull(),
        /** The index: the type's package, type and index name, or a shared namespace. */
        index: text("index").primaryKey(),
        /** The indexed values, with the scope they are unique within, as canonical JSON. */
        key: text("key").primaryKey(),
        /** The package of the claiming object's type. */
        packageId: text("package_id").notNull(),
        /** The object claiming the name. */
        objectId: text("object_id").notNull(),
        /** The scope of the object. */
        objectScope: text("object_scope").notNull(),
        /** The owner scope of the name. */
        owner: text("owner").notNull(),
        /** Whether the claim is pending, active or trashed. */
        state: textEnum("state", CLAIM_STATES).notNull(),
        /** The request whose write reserved the name, null once the write committed. */
        requestId: text("request_id"),
        /** The pending write's deadline in UTC epoch milliseconds, null once committed. */
        expiresAt: integer("expires_at"),
    },
    {
        constraints: (columns) => [
            uniqueIndex("claim_id").on(columns.id),
            index("claim_request").on(columns.requestId),
            index("claim_object").on(columns.objectId, columns.index),
            index("claim_owner").on(columns.owner),
            index("claim_expiry").on(columns.expiresAt),
            check("claim_universe", { scope: Scope.universe.id }),
            check("claim_pending", {
                AND: [
                    {
                        OR: [
                            { state: "pending", expiresAt: { isNotNull: true } },
                            { state: { ne: "pending" }, expiresAt: { isNull: true } },
                        ],
                    },
                    {
                        OR: [
                            { state: "pending", requestId: { isNotNull: true } },
                            { state: { ne: "pending" }, requestId: { isNull: true } },
                        ],
                    },
                ],
            }),
        ],
        convert: { 2: { objectScope: Expression.column("owner") } },
        log: {},
    },
);

/** The comparisons of claimed names by index and key. */
const ClaimKey = {
    /** Key a claimed name by its index and key. */
    of(entry: { readonly index: string; readonly key: string }): string {
        return JSON.stringify([entry.index, entry.key]);
    },

    /** List the claims a write left out of the names it inserted. */
    missing(
        claims: readonly Claim[],
        inserted: readonly { readonly index: string; readonly key: string }[],
    ): Claim[] {
        const written = new Set(inserted.map((entry) => ClaimKey.of(entry)));

        return claims.filter((entry) => !written.has(ClaimKey.of(entry)));
    },

    /** List the claims whose names another object claims. */
    refused(
        claims: readonly Claim[],
        found: ReadonlyMap<string, Pick<Claim, "objectId">>,
    ): Claim[] {
        return claims.filter((entry) => {
            const objectId = found.get(ClaimKey.of(entry))?.objectId;

            return objectId !== undefined && objectId !== entry.objectId;
        });
    },

    /** Report whether the same object claims a name in another scope. */
    isCopied(entry: Claim, found: ReadonlyMap<string, Omit<Claim, "packageId">>): boolean {
        const claimed = found.get(ClaimKey.of(entry));

        return (
            claimed !== undefined &&
            claimed.objectId === entry.objectId &&
            claimed.objectScope !== entry.objectScope
        );
    },
};

/** Key values within a scope, folded as their index declares. */
function keyOf(declared: ObjectIndex, within: string, values: readonly unknown[]): string {
    // leave out the characters the index folds from string values
    const folded =
        declared.fold === "hyphens"
            ? values.map((value) => (typeof value === "string" ? value.replaceAll("-", "") : value))
            : values;

    return canonicalize([within, ...folded]);
}

/** Read the universe-wide index of a type's key. */
function universalIndex(type: ObjectType): string | undefined {
    const key = type.keyed;
    const found = Object.entries(type.indexes).find(
        ([, declared]) =>
            declared.fold === undefined &&
            declared.on.at(-1) === key &&
            !(declared.across() instanceof ObjectType),
    );

    return found?.[0];
}
