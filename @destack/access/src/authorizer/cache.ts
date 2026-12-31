import {
    type Change,
    DatabaseError,
    LOG_TABLES,
    type LogPosition,
    type Select,
    type RecordImage,
    TABLE,
    type Table,
} from "@destack/db";
import { type DatabaseConnection, ReadSet, type Snapshot } from "@destack/db/database";
import { nth, present, zip } from "@destack/schema";
import type { accessRelationship } from "../relationship/table.ts";
import type { accessRole, accessRolePermission } from "../role/table.ts";
import type { Access } from "./access.ts";
import type { Decision } from "./decision.ts";

/** The accesses cached per database: one per active caller and scope, 24 KB each, 3 MB in all. */
const CACHED_ACCESSES = 128;

/** The decisions cached per database: one per caller and object, 8 KB each, 2 MB in all. */
const CACHED_DECISIONS = 256;

/** The role sets cached per database: one per active scope, 2 KB each, 128 KB in all. */
const CACHED_ROLES = 64;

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
    /** Whether it was read without a position. */
    readonly isLive: boolean;
}

/** Why cached reads are not current at a later position, with the table that decided it. */
export type CacheConflict =
    | { readonly kind: "epoch" | "compacted" }
    | { readonly kind: "unlogged" | "changed"; readonly table: string };

/** Why a resolution read its access again instead of taking a cached one, with a changed table. */
export type CacheMiss =
    | CacheConflict
    | { readonly kind: "position" | "incomplete" | "absent" | "expired" | "touched" }
    | { readonly kind: "version"; readonly table: string };

/** Why a resolution cached no access: no known head, a commit, a written row or a table. */
export type CacheSkip =
    | CacheConflict
    | { readonly kind: "head" | "generation" | "touched" }
    | { readonly kind: "unversioned"; readonly table: string };

/** A cache's answer: a current access, else why it has none. */
export type CacheAnswer = { readonly access: Access } | { readonly miss: CacheMiss };

/** A decision cache's answer: a current decision, else why it has none. */
export type DecisionCacheAnswer = { readonly decision: Decision } | { readonly miss: CacheMiss };

/** The accesses and decisions resolved in one database, reused while current. */
export class AuthorizerCache {
    /** The resolved accesses by caller, scope and links, the oldest read first. */
    readonly #accesses = new Map<string, CacheEntry<Access>>();
    /** The checked decisions by caller, scopes, permission and target, the oldest read first. */
    readonly #decisions = new Map<string, CacheEntry<Decision>>();
    /** The roles, permissions and role relationships by scope, the oldest read first. */
    readonly #roles = new Map<
        string,
        CacheEntry<{
            readonly rows: readonly Select<typeof accessRole>[];
            readonly permissions: readonly Select<typeof accessRolePermission>[];
            readonly relationships: readonly RecordImage<typeof accessRelationship>[];
            readonly until?: undefined;
        }>
    >();

    /** The log's changes up to one position, which every entry checks its reads against. */
    #changes:
        | {
              /** The connection that reads them. */
              readonly database: DatabaseConnection;
              /** The position. */
              readonly through: LogPosition;
              /** The changes to some tables after a sequence, by both, absent once compacted. */
              readonly ranges: Map<string, Promise<readonly Change[] | undefined>>;
          }
        | undefined;

    /** Read a cached access current at the snapshot, before its expiry, adding its reads. */
    async get(key: string, snapshot: Snapshot, now: number): Promise<CacheAnswer> {
        const answer = await this.#get(this.#accesses, key, snapshot, now);

        return "value" in answer ? { access: answer.value } : answer;
    }

    /** Cache a resolved access up to the head, dropping the oldest read, or return why not. */
    put(
        key: string,
        access: Access,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<CacheSkip | undefined> {
        return this.#put(this.#accesses, CACHED_ACCESSES, key, access, tables, reads, snapshot);
    }

    /** Read a cached decision current at the snapshot, before its expiry, adding its reads. */
    async getDecision(key: string, snapshot: Snapshot, now: number): Promise<DecisionCacheAnswer> {
        const answer = await this.#get(this.#decisions, key, snapshot, now);

        return "value" in answer ? { decision: answer.value } : answer;
    }

    /** Cache a checked decision up to the head, dropping the oldest read, or return why not. */
    putDecision(
        key: string,
        decision: Decision,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<CacheSkip | undefined> {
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
              readonly relationships: readonly RecordImage<typeof accessRelationship>[];
          }
        | undefined
    > {
        const answer = await this.#get(this.#roles, scope, snapshot, 0);

        return "value" in answer ? answer.value : undefined;
    }

    /** Cache a scope's roles up to the head, dropping the oldest read, or return why not. */
    putRoles(
        scope: string,
        roles: {
            readonly rows: readonly Select<typeof accessRole>[];
            readonly permissions: readonly Select<typeof accessRolePermission>[];
            readonly relationships: readonly RecordImage<typeof accessRelationship>[];
            readonly until?: undefined;
        },
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<CacheSkip | undefined> {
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

        // keep the positions it is current at as the latest read, and add the reads it stands for
        entries.delete(key);
        entries.set(key, current);
        snapshot.reads?.add(known.reads);

        return { value: known.value };
    }

    /** Cache an entry up to the head within a limit, or return why not. */
    async #put<Value extends { readonly until?: number | undefined }>(
        entries: Map<string, CacheEntry<Value>>,
        limit: number,
        key: string,
        value: Value,
        touched: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): Promise<CacheSkip | undefined> {
        // leave out the log's tables, which a read at a position goes through
        const tables =
            snapshot.position === undefined
                ? touched
                : touched.filter((table) => !LOG_TABLES.includes(table));

        // take the head and versions before reading the log, and the earliest position the reads may date from
        const { database } = snapshot;
        const { commits } = database.state;
        const head = commits.position;
        const versions = commits.versions(tables);
        const from = snapshot.position ?? snapshot.base;

        // refuse one read earlier without a known head, or once a change since touches its reads
        if (from !== undefined) {
            const skip: CacheSkip | undefined =
                head === undefined
                    ? { kind: "head" }
                    : await this.#conflict(reads, reads.tables, from, head, database);
            if (skip !== undefined) {
                return skip;
            }
        }

        // cache it as the latest read
        entries.delete(key);
        entries.set(key, {
            value,
            tables,
            versions,
            reads,
            positions: head === undefined ? undefined : [from ?? head, head],
            isLive: snapshot.position === undefined,
        });

        // drop the least recently read past the limit
        for (const oldest of entries.keys()) {
            if (entries.size <= limit) {
                break;
            }
            entries.delete(oldest);
        }

        return undefined;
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
        // miss one the position cannot take
        else if (!isComparable || (known.isLive && snapshot.position !== undefined)) {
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
            const conflict = await this.#conflict(reads, tables, positions[1], target, database);

            return conflict === undefined
                ? { ...known, versions, positions: [positions[0], target] }
                : { miss: { kind: "version", table: nth(changed, 0) } };
        }
        // take one the log left alone since
        else {
            const conflict = await this.#conflict(
                reads,
                reads.tables,
                positions[1],
                target,
                database,
            );

            return conflict === undefined
                ? { ...known, positions: [positions[0], target] }
                : { miss: conflict };
        }
    }

    /** Find why reads at a position are not current at a later one, undefined while they are. */
    async #conflict(
        reads: ReadSet,
        tables: readonly Table[],
        after: LogPosition,
        through: LogPosition,
        database: DatabaseConnection,
    ): Promise<CacheConflict | undefined> {
        // refuse positions in other log epochs
        if (after.log !== through.log || after.epoch !== through.epoch) {
            return { kind: "epoch" };
        }

        // refuse tables the log lacks
        const { unlogged } = database.state;
        const names = tables.map((table) => table[TABLE].sqlName);
        const missing = names.find((name) => unlogged.has(name));
        if (missing !== undefined) {
            return { kind: "unlogged", table: missing };
        }

        // read the changes between, unless there is nothing to read
        if (tables.length === 0 || after.sequence >= through.sequence) {
            return undefined;
        }
        const changes = await this.#changesBetween(tables, after.sequence, through, database);
        if (changes === undefined) {
            return { kind: "compacted" };
        }

        // find the first change that touches the reads
        const change = changes.find((each) => reads.touches(each));

        return change === undefined
            ? undefined
            : { kind: "changed", table: change.table[TABLE].sqlName };
    }

    /** Read the changes to some tables after a sequence once, absent once compacted. */
    #changesBetween(
        tables: readonly Table[],
        after: number,
        through: LogPosition,
        database: DatabaseConnection,
    ): Promise<readonly Change[] | undefined> {
        // start again on another connection or at another position
        const known = this.#changes;
        const isKnown =
            known?.database === database &&
            known.through.log === through.log &&
            known.through.epoch === through.epoch &&
            known.through.sequence === through.sequence;
        if (!isKnown) {
            this.#changes = { database, through, ranges: new Map() };
        }
        const { ranges } = present(this.#changes, "the changes started");

        // take the range another entry reads, else read it
        const names = tables.map((table) => table[TABLE].sqlName).toSorted();
        const key = JSON.stringify([after, names]);
        const range =
            ranges.get(key) ??
            database.log.range({ tables, after }, through.sequence).catch((error: unknown) => {
                if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    throw error;
                }

                return undefined;
            });
        ranges.set(key, range);

        // let the next entry read it again once it fails
        range.catch(() => ranges.delete(key));

        return range;
    }
}
