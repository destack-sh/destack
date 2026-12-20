import type { ObjectReference } from "@destack/sync";
import { type LogPosition, type Select, type SelectRecord, TABLE, type Table } from "@destack/db";
import { type DatabaseConnection, ReadSet, type Snapshot } from "@destack/db/database";
import { nth, zip } from "@destack/schema";
import { accessRelationship } from "../relationship/table.ts";
import type { accessRole, accessRolePermission } from "../role/table.ts";
import type { Access } from "./access.ts";
import type { Authority } from "./authority.ts";
import type { Decision } from "./decision.ts";
import { Lookup } from "./lookup.ts";

/** The accesses cached per database: a few per active caller and scope, about 1 KB each. */
const CACHED_ACCESSES = 4096;

/** The decisions cached per database: a few per active caller and object, about 512 B each. */
const CACHED_DECISIONS = 8192;

/** The scope role sets cached per database: one per active scope. */
const CACHED_ROLES = 1024;

/** The SQL name of the relationship table, whose version the cached bindings follow. */
const RELATIONSHIPS = accessRelationship[TABLE].sqlName;

/** A cached value with what its read touched, current while no change touches those reads. */
interface CacheEntry<Value extends { readonly until?: number | undefined }> {
    /** The cached value. */
    readonly value: Value;
    /** The SQL names of the tables its read touched. */
    readonly tables: readonly string[];
    /** The commit version of each table at the latest position it is current at. */
    readonly versions: readonly number[];
    /** The rows and scans its read touched, added to each later call's reads. */
    readonly reads: ReadSet;
    /** The earliest and latest positions it is current at, absent while the watch knew none. */
    readonly positions: readonly [from: LogPosition, through: LogPosition] | undefined;
}

/** Why a resolution read its access again instead of taking a cached one, with a changed table. */
export type CacheMiss =
    | { readonly kind: "position" | "incomplete" | "absent" | "expired" | "touched" }
    | { readonly kind: "version"; readonly table: string };

/** Why a resolution kept no access: a position, a commit, a written row or an unversioned table. */
export type CacheSkip =
    | { readonly kind: "position" | "generation" | "touched" }
    | { readonly kind: "unversioned"; readonly table: string };

/** A cache's answer: a current access, else why it has none. */
export type CacheAnswer = { readonly access: Access } | { readonly miss: CacheMiss };

/** A decision cache's answer: a current decision, else why it has none. */
export type DecisionCacheAnswer = { readonly decision: Decision } | { readonly miss: CacheMiss };

/** The objects an authority's role bindings sit on, current while the relationship table stays. */
interface BindingsEntry {
    /** The objects, all past the bound, which calls reuse while the read runs. */
    readonly objects: Promise<"all" | readonly ObjectReference[]>;
    /** The relationship table's commit version before the read. */
    readonly version: number;
    /** The log position the read dates from, absent while the watch knew none. */
    readonly position: LogPosition | undefined;
    /** The rows the read scanned, added to each later call's reads. */
    readonly reads: ReadSet;
}

/** The accesses, decisions and bindings resolved in one database, reused while current. */
export class AuthorizerCache {
    /** The resolved accesses by caller, scope and links, oldest first. */
    readonly #accesses = new Map<string, CacheEntry<Access>>();
    /** The checked decisions by caller, scope chain, permission and target, oldest first. */
    readonly #decisions = new Map<string, CacheEntry<Decision>>();
    /** The roles, permissions and role relationships by scope, oldest first. */
    readonly #roles = new Map<
        string,
        CacheEntry<{
            readonly rows: readonly Select<typeof accessRole>[];
            readonly permissions: readonly Select<typeof accessRolePermission>[];
            readonly relationships: readonly SelectRecord<typeof accessRelationship>[];
            readonly until?: undefined;
        }>
    >();
    /** The objects each authority's role bindings sit on, by authority. */
    readonly #bindings = new WeakMap<Authority, BindingsEntry>();

    /** Read a cached access current at the snapshot, before its expiry, adding its reads. */
    async get(key: string, snapshot: Snapshot, now: number): Promise<CacheAnswer> {
        const answer = await this.#get(this.#accesses, key, snapshot, now);

        return "value" in answer ? { access: answer.value } : answer;
    }

    /** Cache a resolved access current up to the head, dropping the oldest, else refuse it. */
    put(
        key: string,
        access: Access,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<boolean> {
        return this.#put(this.#accesses, CACHED_ACCESSES, key, access, tables, reads, snapshot);
    }

    /** Read a cached decision current at the snapshot, before its expiry, adding its reads. */
    async getDecision(key: string, snapshot: Snapshot, now: number): Promise<DecisionCacheAnswer> {
        const answer = await this.#get(this.#decisions, key, snapshot, now);

        return "value" in answer ? { decision: answer.value } : answer;
    }

    /** Cache a checked decision current up to the head, dropping the oldest, else refuse it. */
    putDecision(
        key: string,
        decision: Decision,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<boolean> {
        return this.#put(this.#decisions, CACHED_DECISIONS, key, decision, tables, reads, snapshot);
    }

    /** Read a scope's cached roles current at the snapshot, adding their reads. */
    async getRoles(
        scope: string,
        snapshot: Snapshot,
    ): Promise<
        | {
              readonly rows: readonly Select<typeof accessRole>[];
              readonly permissions: readonly Select<typeof accessRolePermission>[];
              readonly relationships: readonly SelectRecord<typeof accessRelationship>[];
          }
        | undefined
    > {
        const answer = await this.#get(this.#roles, scope, snapshot, 0);

        return "value" in answer ? answer.value : undefined;
    }

    /** Cache a scope's roles current up to the head, dropping the oldest, else refuse it. */
    putRoles(
        scope: string,
        roles: {
            readonly rows: readonly Select<typeof accessRole>[];
            readonly permissions: readonly Select<typeof accessRolePermission>[];
            readonly relationships: readonly SelectRecord<typeof accessRelationship>[];
            readonly until?: undefined;
        },
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<boolean> {
        return this.#put(this.#roles, CACHED_ROLES, scope, roles, tables, reads, snapshot);
    }

    /** Read a cached entry current at the snapshot, before its expiry, adding its reads. */
    async #get<Value extends { readonly until?: number | undefined }>(
        entries: Map<string, CacheEntry<Value>>,
        key: string,
        snapshot: Snapshot,
        now: number,
    ): Promise<{ readonly value: Value } | { readonly miss: CacheMiss }> {
        // find the entry, else miss it
        const known = entries.get(key);
        if (known === undefined) {
            return { miss: { kind: "absent" } };
        }

        // miss one past its expiry, before reading the log for it
        if (
            !Number.isFinite(now) ||
            (known.value.until !== undefined && now >= known.value.until)
        ) {
            return { miss: { kind: "expired" } };
        }

        // miss one a change touched up to the snapshot, and one whose rows the snapshot wrote
        const current = await this.#current(known, snapshot);
        if ("miss" in current) {
            return current;
        } else if ((await snapshot.touched(known.reads)) !== undefined) {
            return { miss: { kind: "touched" } };
        }

        // keep the positions it is current at, and add the reads it stands for
        entries.set(key, current);
        snapshot.reads?.add(known.reads);

        return { value: known.value };
    }

    /** Cache an entry up to the head, dropping the oldest past the limit, else refuse it. */
    async #put<Value extends { readonly until?: number | undefined }>(
        entries: Map<string, CacheEntry<Value>>,
        limit: number,
        key: string,
        value: Value,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<boolean> {
        // take the head and versions before reading the log, and the earliest position the reads may date from
        const { database } = snapshot;
        const { commits } = database.state;
        const head = commits.position;
        const versions = commits.versions(tables);
        const from = snapshot.position ?? snapshot.base;

        // keep one read at the head there, and one read earlier once no change since touches its reads
        const isCurrent =
            from === undefined ||
            (head !== undefined &&
                (await AuthorizerCache.#isUntouched(reads, reads.tables, from, head, database)));
        if (!isCurrent) {
            return false;
        }
        entries.delete(key);
        entries.set(key, {
            value,
            tables,
            versions,
            reads,
            positions: head === undefined ? undefined : [from ?? head, head],
        });

        // drop the oldest past the limit
        for (const oldest of entries.keys()) {
            if (entries.size <= limit) {
                break;
            }
            entries.delete(oldest);
        }

        return true;
    }

    /** Widen an entry's positions to a snapshot's, missing it once a change touches its reads. */
    async #current<Value extends { readonly until?: number | undefined }>(
        known: CacheEntry<Value>,
        snapshot: Snapshot,
    ): Promise<CacheEntry<Value> | { readonly miss: CacheMiss }> {
        // take the head and the tables a commit changed since the latest position, before reading the log
        const { database } = snapshot;
        const { commits, unlogged } = database.state;
        const head = commits.position;
        const versions = commits.versions(known.tables);
        const changed = zip(known.tables, zip(versions, known.versions))
            .filter(([, [version, read]]) => version !== read)
            .map(([table]) => table);

        // compare positions in one log epoch, with every changed table read and logged
        const target = snapshot.position ?? head;
        const { positions, reads } = known;
        const read = new Set(reads.tables.map((table) => table[TABLE].sqlName));
        const isComparable =
            target !== undefined &&
            positions !== undefined &&
            target.log === positions[0].log &&
            target.epoch === positions[0].epoch &&
            changed.every((table) => read.has(table) && !unlogged.has(table));

        // take one at the head no commit changed as it is
        if (snapshot.position === undefined && changed.length === 0) {
            return known;
        }
        // miss one at the head without comparable positions
        else if (!isComparable && snapshot.position === undefined) {
            return { miss: { kind: "version", table: nth(changed, 0) } };
        }
        // miss one at a position without comparable positions
        else if (!isComparable) {
            return { miss: { kind: "position" } };
        }
        // take one inside its positions as it is
        else if (
            target.sequence >= positions[0].sequence &&
            target.sequence <= positions[1].sequence
        ) {
            return known;
        }
        // miss one at a position before its positions
        else if (target.sequence < positions[0].sequence) {
            return { miss: { kind: "position" } };
        }
        // widen one forward to the head no change since touched in a changed table, at the head's versions
        else if (snapshot.position === undefined) {
            const tables = reads.tables.filter((table) => changed.includes(table[TABLE].sqlName));
            const isUntouched = await AuthorizerCache.#isUntouched(
                reads,
                tables,
                positions[1],
                target,
                database,
            );

            return isUntouched
                ? { ...known, versions, positions: [positions[0], target] }
                : { miss: { kind: "version", table: nth(changed, 0) } };
        }
        // take one at a later position no change since touched in a changed table
        else {
            const tables = reads.tables.filter((table) => changed.includes(table[TABLE].sqlName));
            const isUntouched = await AuthorizerCache.#isUntouched(
                reads,
                tables,
                positions[1],
                target,
                database,
            );

            return isUntouched ? known : { miss: { kind: "position" } };
        }
    }

    /** Report whether no logged change to some tables between two positions touches reads. */
    static async #isUntouched(
        reads: ReadSet,
        tables: readonly Table[],
        after: LogPosition,
        through: LogPosition,
        database: DatabaseConnection,
    ): Promise<boolean> {
        // refuse positions in other log epochs, and tables the log lacks
        const { unlogged } = database.state;
        if (
            after.log !== through.log ||
            after.epoch !== through.epoch ||
            tables.some((table) => unlogged.has(table[TABLE].sqlName))
        ) {
            return false;
        }

        // read the changes between, unless there is nothing to read
        if (tables.length === 0 || after.sequence >= through.sequence) {
            return true;
        }
        const changes = await database.log.range(
            { tables, after: after.sequence },
            through.sequence,
        );

        return !changes.some((change) => reads.touches(change));
    }

    /** Read the objects this database's bindings to an authority sit on, cached until a commit. */
    async bindings(
        snapshot: Snapshot,
        authority: Authority,
    ): Promise<"all" | readonly ObjectReference[]> {
        // read while the watch misses commits every time
        const { commits } = snapshot.database.state;
        commits.listen();
        if (!commits.isComplete || !commits.isVersioned(RELATIONSHIPS)) {
            return await Lookup.bindings(snapshot, authority);
        }

        // read every time in a snapshot that wrote relationships
        const reads = new ReadSet();
        reads.rows(accessRelationship, {});
        if ((await snapshot.touched(reads)) !== undefined) {
            return await Lookup.bindings(snapshot, authority);
        }

        // take a cached read no commit changed since, at the head or any later position in the same epoch
        const known = this.#bindings.get(authority);
        const version = nth(commits.versions([RELATIONSHIPS]), 0);
        const isCurrent =
            known?.version === version &&
            (snapshot.position === undefined ||
                (known.position !== undefined &&
                    snapshot.position.log === known.position.log &&
                    snapshot.position.epoch === known.position.epoch &&
                    snapshot.position.sequence >= known.position.sequence));
        if (known !== undefined && isCurrent) {
            snapshot.reads?.add(known.reads);

            return await known.objects;
        }

        // read past positions without overwriting the head cache unless the position is at the head
        const head = commits.position;
        const isAtHead =
            snapshot.position === undefined ||
            (head !== undefined &&
                snapshot.position.log === head.log &&
                snapshot.position.epoch === head.epoch &&
                snapshot.position.sequence === head.sequence);
        if (!isAtHead) {
            return await Lookup.bindings(snapshot, authority);
        }

        // read it, which calls meanwhile reuse, and drop it from the cache when it fails
        const objects = Lookup.bindings(snapshot, authority);
        const entry = { objects, version, position: snapshot.position ?? head, reads };
        this.#bindings.set(authority, entry);
        objects.catch(() => {
            if (this.#bindings.get(authority) === entry) {
                this.#bindings.delete(authority);
            }
        });

        return await objects;
    }
}
