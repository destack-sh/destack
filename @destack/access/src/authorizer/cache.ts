import type { ObjectReference } from "@destack/sync";
import { TABLE } from "@destack/db";
import { ReadSet, type Snapshot } from "@destack/db/database";
import { nth, zip } from "@destack/schema";
import { accessRelationship } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authority } from "./authority.ts";
import { Lookup } from "./lookup.ts";

/** The accesses cached per database: a few per active caller and scope, about 1 KB each. */
const CACHED_ACCESSES = 4096;

/** The SQL name of the relationship table, whose version the cached bindings follow. */
const RELATIONSHIPS = accessRelationship[TABLE].sqlName;

/** A resolved access with what its resolution read, current while those tables stay unchanged. */
interface AccessEntry {
    /** The access, bound again to each later call. */
    readonly access: Access;
    /** The SQL names of the tables its resolution read. */
    readonly tables: readonly string[];
    /** The commit version of each table when it resolved. */
    readonly versions: readonly number[];
    /** The rows and scans its resolution read, added to each later call's reads. */
    readonly reads: ReadSet;
}

/** Why a resolution read its access again instead of taking a cached one, with a changed table. */
export type CacheMiss =
    | { readonly kind: "position" | "incomplete" | "absent" | "expired" | "touched" }
    | { readonly kind: "version"; readonly table: string };

/** Why a resolution kept no access: a commit meanwhile, a written row, or an unversioned table. */
export type CacheSkip =
    | { readonly kind: "generation" | "touched" }
    | { readonly kind: "unversioned"; readonly table: string };

/** A cache's answer: a current access, else why it has none. */
export type CacheAnswer = { readonly access: Access } | { readonly miss: CacheMiss };

/** The objects an authority's role bindings sit on, current while the relationship table stays. */
interface BindingsEntry {
    /** The objects, all past the bound, which calls reuse while the read runs. */
    readonly objects: Promise<"all" | readonly ObjectReference[]>;
    /** The relationship table's commit version before the read. */
    readonly version: number;
    /** The rows the read scanned, added to each later call's reads. */
    readonly reads: ReadSet;
}

/** The accesses and bindings an authorizer resolved in one database, reused while current. */
export class AuthorizerCache {
    /** The resolved accesses by caller, scope and links, oldest first. */
    readonly #accesses = new Map<string, AccessEntry>();
    /** The objects each authority's role bindings sit on, by authority. */
    readonly #bindings = new WeakMap<Authority, BindingsEntry>();

    /** Read a cached access no commit or write changed, before its expiry, adding its reads. */
    async get(key: string, snapshot: Snapshot, now: number): Promise<CacheAnswer> {
        // find the access, else miss it
        const known = this.#accesses.get(key);
        if (known === undefined) {
            return { miss: { kind: "absent" } };
        }

        // miss one past its expiry, one whose tables a commit changed, and one whose rows the snapshot wrote
        const { commits } = snapshot.database.state;
        const changed = zip(known.tables, zip(commits.versions(known.tables), known.versions)).find(
            ([, [version, read]]) => version !== read,
        );
        if (
            !Number.isFinite(now) ||
            (known.access.until !== undefined && now >= known.access.until)
        ) {
            return { miss: { kind: "expired" } };
        } else if (changed !== undefined) {
            return { miss: { kind: "version", table: changed[0] } };
        } else if ((await snapshot.touched(known.reads)) !== undefined) {
            return { miss: { kind: "touched" } };
        }

        // add the reads it stands for
        snapshot.reads?.add(known.reads);

        return { access: known.access };
    }

    /** Cache a resolved access with what it read, dropping the oldest past the limit. */
    put(
        key: string,
        access: Access,
        tables: readonly string[],
        reads: ReadSet,
        snapshot: Snapshot,
    ): void {
        // record it as the newest, at its tables' current versions
        const { commits } = snapshot.database.state;
        this.#accesses.delete(key);
        this.#accesses.set(key, { access, tables, versions: commits.versions(tables), reads });

        // drop the oldest past the limit
        for (const oldest of this.#accesses.keys()) {
            if (this.#accesses.size <= CACHED_ACCESSES) {
                break;
            }
            this.#accesses.delete(oldest);
        }
    }

    /** Read the objects this database's bindings to an authority sit on, cached until a commit. */
    async bindings(
        snapshot: Snapshot,
        authority: Authority,
    ): Promise<"all" | readonly ObjectReference[]> {
        // read at a position, or while the watch misses commits, every time
        const { commits } = snapshot.database.state;
        commits.listen();
        if (
            snapshot.position !== undefined ||
            !commits.isComplete ||
            !commits.isVersioned(RELATIONSHIPS)
        ) {
            return await Lookup.bindings(snapshot, authority);
        }

        // read every time in a snapshot that wrote relationships
        const reads = new ReadSet();
        reads.rows(accessRelationship, {});
        if ((await snapshot.touched(reads)) !== undefined) {
            return await Lookup.bindings(snapshot, authority);
        }

        // take a cached read no commit changed since, adding its reads
        const known = this.#bindings.get(authority);
        const version = nth(commits.versions([RELATIONSHIPS]), 0);
        if (known?.version === version) {
            snapshot.reads?.add(known.reads);

            return await known.objects;
        }

        // read it, which calls meanwhile reuse, and drop it from the cache when it fails
        const objects = Lookup.bindings(snapshot, authority);
        const entry = { objects, version, reads };
        this.#bindings.set(authority, entry);
        objects.catch(() => {
            if (this.#bindings.get(authority) === entry) {
                this.#bindings.delete(authority);
            }
        });

        return await objects;
    }
}
