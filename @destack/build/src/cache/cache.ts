import { asc, count, eq, inArray, lte, Now } from "@destack/db";
import type { Controller } from "@destack/db/database";
import { Digest, nth } from "@destack/schema";
import type { TransformCache } from "@destack/package/build";
import { PackageFile } from "@destack/package/file";
import { BuildStore } from "../store/store.ts";
import { BuildObject } from "../store/object.ts";
import { buildCache, buildRoot } from "../store/table.ts";
import { BuildCacheEntry } from "./entry.ts";

/** How long a cache entry or a used build lasts past its last use: a week. */
export const CACHE_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** How often a store records a use: daily, a seventh of a cache entry's or build's lifetime. */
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

    /** Cache over a build store. */
    constructor(store: BuildStore) {
        this.#store = store;
    }

    /** Read many cache keys' entries in one query, recording each stale use once a day. */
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
                if (now - row.usedAt >= USE_MILLISECONDS) {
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

    /** Read a cache key's entry, recording its use once a day, absent for a miss. */
    async get(key: Digest): Promise<BuildCacheEntry | undefined> {
        // read the entry, a root of what it references while it lives
        const [row] = await this.#store.database
            .select({ entry: buildCache.entry, usedAt: buildCache.usedAt })
            .from(buildCache)
            .where(eq(buildCache.key, key));

        // record a hit's use once a day
        const now = this.#store.environment.clock.now();
        if (row !== undefined && now - row.usedAt >= USE_MILLISECONDS) {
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
        await this.#store.write(BuildObject.files([{ digest: file.digest, bytes }]));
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
        // drop the unused entries and their roots, which retires what only they kept
        const now = this.#store.environment.clock.now();
        await this.#store.database.transaction(async (transaction) => {
            const unused = await transaction
                .delete(buildCache)
                .where(lte(buildCache.usedAt, now - CACHE_MILLISECONDS))
                .returning({ key: buildCache.key });
            await transaction.delete(buildRoot).where(
                inArray(
                    buildRoot.name,
                    unused.map(({ key }) => `${CACHE_ROOT_PREFIX}${key}`),
                ),
            );
        });

        // look again once the oldest entry left ends
        const [oldest] = await this.#store.database
            .select({ usedAt: buildCache.usedAt })
            .from(buildCache)
            .orderBy(asc(buildCache.usedAt))
            .limit(1);

        return oldest === undefined ? undefined : oldest.usedAt + CACHE_MILLISECONDS;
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

    /** Drop the oldest share of entries the excess makes up, and prune, until the store fits. */
    async #evict(maxBytes: number): Promise<void> {
        for (
            let size = await this.#store.size();
            size > maxBytes;
            size = await this.#store.size()
        ) {
            // take the excess share of least recently used entries, else of the earliest leases
            const excess = (size - maxBytes) / size;
            const counted = await this.#store.database.select({ count: count() }).from(buildCache);
            const share = Math.max(1, Math.ceil(nth(counted, 0).count * excess));
            const oldest = await this.#store.database
                .select({ key: buildCache.key })
                .from(buildCache)
                .orderBy(asc(buildCache.usedAt))
                .limit(share);
            const leased = oldest.length === 0 ? await this.#store.blobs.leases(excess) : [];
            if (oldest.length === 0 && leased.length === 0) {
                return;
            }

            // drop the entries and their roots at once
            if (oldest.length > 0) {
                const keys = oldest.map(({ key }) => key);
                await this.#store.database.transaction(async (transaction) => {
                    await transaction.delete(buildCache).where(inArray(buildCache.key, keys));
                    await transaction.delete(buildRoot).where(
                        inArray(
                            buildRoot.name,
                            keys.map((key) => `${CACHE_ROOT_PREFIX}${key}`),
                        ),
                    );
                });
            }
            // end the leases
            else {
                await this.#store.blobs.release(leased);
            }

            // delete what nothing retains at once, as no other process reads the store
            await this.#store.prune();
        }
    }
}
