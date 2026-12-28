import { asc, count, eq, inArray, lte, Now } from "@destack/db";
import type { Controller } from "@destack/db/database";
import { Digest, nth } from "@destack/schema";
import type { TransformCache } from "@destack/package/build";
import { PackageFile } from "@destack/package/file";
import { BuildStore } from "../store/store.ts";
import { BuildObject } from "../store/object.ts";
import { BuildOrigin } from "../store/origin.ts";
import { buildCache, buildRoot } from "../store/table.ts";
import { BuildCacheEntry } from "./entry.ts";

/** How long a cache entry or a used build lasts past its last use: a week. */
export const CACHE_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** How often an open store records a use again: daily, a seventh of an entry's lifetime. */
export const USE_MILLISECONDS = 24 * 60 * 60_000;

/** The prefix of the root a cache entry retains its blobs by, followed by its key. */
export const CACHE_ROOT_PREFIX = "cache:";

/** The directory of the files a cache keeps under their keys. */
const FILE_DIRECTORY = "transforms";

/** How many cache keys to query or update in one SQLite batch. */
const BATCH_ROWS = 400;

/** A cache key's build, and how the cache answered: stored, built now, or joined. */
export interface BuildCacheOutcome {
    /** The build's manifest digest. */
    readonly manifest: Digest;
    /** How the cache answered the key. */
    readonly cache: "hit" | "miss" | "joined";
}

/** A build store's cache: entries by key, each retaining what it references until unused a week. */
export class BuildCache implements TransformCache {
    /** The store whose blobs the entries reference. */
    readonly #store: BuildStore;
    /** The builds of cache keys in flight, so callers asking at once build each key once. */
    readonly #building = new Map<Digest, Promise<BuildCacheOutcome>>();
    /** When the store opened, in UTC epoch milliseconds. */
    readonly #openedAt: number;

    /** Cache over a build store. */
    constructor(store: BuildStore) {
        this.#store = store;
        this.#openedAt = store.environment.clock.now();
    }

    /** Report whether an entry's last use predates this store's opening or a day. */
    #isStale(usedAt: number, now: number): boolean {
        return usedAt < this.#openedAt || now - usedAt >= USE_MILLISECONDS;
    }

    /** Read many cache keys' entries in one query, recording their use at most once a day. */
    async getMany(keys: readonly Digest[]): Promise<Map<Digest, BuildCacheEntry>> {
        // return early for an empty batch
        const unique = [...new Set(keys)];
        if (unique.length === 0) {
            return new Map();
        }

        // read all entries in batches and refresh stale timestamps in batches
        const now = this.#store.environment.clock.now();
        const found = new Map<Digest, BuildCacheEntry>();
        const stale: string[] = [];
        for (let start = 0; start < unique.length; start += BATCH_ROWS) {
            const batch = unique.slice(start, start + BATCH_ROWS);
            const rows = await this.#store.database
                .select({ key: buildCache.key, entry: buildCache.entry, usedAt: buildCache.usedAt })
                .from(buildCache)
                .where(inArray(buildCache.key, batch));
            for (const row of rows) {
                found.set(Digest.parse(row.key), row.entry);
                if (this.#isStale(row.usedAt, now)) {
                    stale.push(row.key);
                }
            }
        }
        for (let start = 0; start < stale.length; start += BATCH_ROWS) {
            await this.#store.database
                .update(buildCache)
                .set({ usedAt: now })
                .where(inArray(buildCache.key, stale.slice(start, start + BATCH_ROWS)));
        }

        return found;
    }

    /** Read a cache key's entry, recording its use at most once a day, absent for a miss. */
    async get(key: Digest): Promise<BuildCacheEntry | undefined> {
        // read the entry, a root of what it references while it lives
        const [row] = await this.#store.database
            .select({ entry: buildCache.entry, usedAt: buildCache.usedAt })
            .from(buildCache)
            .where(eq(buildCache.key, key));

        // record a hit's use
        const now = this.#store.environment.clock.now();
        if (row !== undefined && this.#isStale(row.usedAt, now)) {
            await this.#store.database
                .update(buildCache)
                .set({ usedAt: now })
                .where(eq(buildCache.key, key));
        }

        return row?.entry;
    }

    /** Store an entry under a cache key, once the manifest or files it references are stored. */
    async set(key: Digest, entry: BuildCacheEntry): Promise<void> {
        // record the entry at the use time
        const usedAt = this.#store.environment.clock.now();
        await this.#store.database.transaction(async (transaction) => {
            await transaction
                .insert(buildCache)
                .values({ key, entry, usedAt })
                .onConflictDoUpdate({ target: buildCache.key, set: { entry, usedAt } });

            // retain what it references under its root
            await BuildStore.replaceRoot(
                transaction,
                `${CACHE_ROOT_PREFIX}${key}`,
                new Set(BuildCacheEntry.digests(entry)),
            );
        });
    }

    /** Read the file a key caches, absent on a miss. */
    async read(key: Digest): Promise<Uint8Array<ArrayBuffer> | undefined> {
        const entry = await this.get(key);

        return entry?.kind === "file" ? await this.#store.file(entry.file) : undefined;
    }

    /** Store a file under a key for later builds. */
    async write(key: Digest, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
        // store the file's bytes, then the entry referencing them
        const { crypto } = this.#store.environment;
        const path = `${FILE_DIRECTORY}/${key}`;
        const file = await PackageFile.describe(path, "application/octet-stream", bytes, crypto);
        await this.#store.write(
            BuildObject.files([{ digest: file.digest, bytes }]),
            BuildOrigin.machine,
        );
        await this.set(key, { kind: "file", file });
    }

    /** Take the build a key caches, else build and cache it once for all callers at once. */
    build(key: Digest, build: () => Promise<Digest>): Promise<BuildCacheOutcome> {
        // join a build of the key in flight
        const flying = this.#building.get(key);
        if (flying !== undefined) {
            return flying.then(({ manifest }) => ({ manifest, cache: "joined" }));
        }

        // build the key once, forgetting the build once it settles
        const building = (async (): Promise<BuildCacheOutcome> => {
            // take the cached build, else build and cache its manifest
            const entry = await this.get(key);
            if (entry?.kind === "build") {
                return { manifest: entry.manifest, cache: "hit" };
            }
            const built = await build();
            await this.set(key, { kind: "build", manifest: built });

            return { manifest: built, cache: "miss" };
        })();
        this.#building.set(key, building);
        void building.finally(() => this.#building.delete(key)).catch(() => undefined);

        return building;
    }

    /** Drop cache entries unused for a week with their roots, answering the next one's end. */
    async expire(): Promise<number | undefined> {
        // drop the entries of a week ago
        const now = this.#store.environment.clock.now();
        await this.#drop(now - CACHE_MILLISECONDS);

        // look again once the oldest entry left ends
        const [oldest] = await this.#store.database
            .select({ usedAt: buildCache.usedAt })
            .from(buildCache)
            .orderBy(asc(buildCache.usedAt))
            .limit(1);

        return oldest === undefined ? undefined : oldest.usedAt + CACHE_MILLISECONDS;
    }

    /** Drop the entries last used by a moment with their roots, retiring what only they kept. */
    async #drop(usedBy: number): Promise<void> {
        await this.#store.database.transaction(async (transaction) => {
            const unused = await transaction
                .delete(buildCache)
                .where(lte(buildCache.usedAt, usedBy))
                .returning({ key: buildCache.key });
            await transaction.delete(buildRoot).where(
                inArray(
                    buildRoot.name,
                    unused.map(({ key }) => `${CACHE_ROOT_PREFIX}${key}`),
                ),
            );
        });
    }

    /** Release what was last used by a moment, entries and builds, while alone. */
    async #release(usedBy: number): Promise<void> {
        const { blobs } = this.#store;
        await this.#drop(usedBy);
        await blobs.release(await blobs.leases({ until: usedBy + CACHE_MILLISECONDS }));
    }

    /** Declare the controller dropping the cache entries unused for a week. */
    controller(): Controller<typeof buildCache> {
        return {
            name: "destack.build.expire",
            table: buildCache,
            when: { usedAt: { lte: new Now().minus({ milliseconds: CACHE_MILLISECONDS }) } },
            by: [],
            reconcile: async () => {
                await this.expire();
            },
        };
    }

    /** Evict the least recently used entries and leases until the store fits, while alone. */
    evict(maxBytes: number): Promise<void> {
        return this.#store.scope.span("destack.build.evict", {}, () => this.#evict(maxBytes));
    }

    /** Release what the oldest entries used, a share as large as the excess, until it fits. */
    async #evict(maxBytes: number): Promise<void> {
        for (
            let size = await this.#store.size();
            size > maxBytes;
            size = await this.#store.size()
        ) {
            // find the last use in the excess share of least recently used entries
            const excess = (size - maxBytes) / size;
            const counted = await this.#store.database.select({ count: count() }).from(buildCache);
            const share = Math.ceil(nth(counted, 0).count * excess);
            const [last] = await this.#store.database
                .select({ usedAt: buildCache.usedAt })
                .from(buildCache)
                .orderBy(asc(buildCache.usedAt))
                .offset(Math.max(share, 1) - 1)
                .limit(1);

            // release what was last used by then
            if (last !== undefined) {
                await this.#release(last.usedAt);
            }
            // else release the earliest leases, stopping without any
            else {
                const leased = await this.#store.blobs.leases(excess);
                if (leased.length === 0) {
                    return;
                }
                await this.#store.blobs.release(leased);
            }

            // delete what nothing retains at once, as no other process reads the store
            await this.#store.prune();
        }
    }

    /** Drop unrooted builds and leases, keeping cache entries whose builds remain rooted. */
    async pruneUnrooted(): Promise<void> {
        // drop every cache root and time lease so pruning keeps only explicit roots
        const rows = await this.#store.database.select().from(buildCache);
        const rootNames = rows.map(({ key }) => `${CACHE_ROOT_PREFIX}${key}`);
        await this.#store.database.transaction(async (transaction) => {
            for (let start = 0; start < rootNames.length; start += BATCH_ROWS) {
                await transaction
                    .delete(buildRoot)
                    .where(inArray(buildRoot.name, rootNames.slice(start, start + BATCH_ROWS)));
            }
        });
        const { blobs } = this.#store;
        await blobs.release(await blobs.leases(1));
        await this.#store.prune();

        // keep cache entries whose referenced digests survived pruning, dropping the rest
        const digests = [...new Set(rows.flatMap(({ entry }) => BuildCacheEntry.digests(entry)))];
        const present = await this.#store.has(digests);
        const kept = new Set(digests.filter((_digest, index) => present[index] === true));
        const dropped: Digest[] = [];
        const restored: { readonly key: Digest; readonly digests: readonly Digest[] }[] = [];
        for (const { key, entry } of rows) {
            const referenced = BuildCacheEntry.digests(entry);
            if (referenced.every((digest) => kept.has(digest))) {
                restored.push({ key, digests: referenced });
            } else {
                dropped.push(key);
            }
        }
        await this.#store.database.transaction(async (transaction) => {
            for (let start = 0; start < dropped.length; start += BATCH_ROWS) {
                await transaction
                    .delete(buildCache)
                    .where(inArray(buildCache.key, dropped.slice(start, start + BATCH_ROWS)));
            }
            for (const { key, digests: referenced } of restored) {
                await BuildStore.replaceRoot(
                    transaction,
                    `${CACHE_ROOT_PREFIX}${key}`,
                    new Set(referenced),
                );
            }
        });
    }
}
