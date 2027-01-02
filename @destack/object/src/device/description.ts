import { abortable, TaskGroup, type Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { ObjectTypeReference, type Subject } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectDescription } from "../object/description.ts";
import { CACHE_NAMES } from "../replica/cache.ts";
import { STORE_FORMAT } from "../replica/connection.ts";
import type { ObjectRemote } from "../replica/remote.ts";
import { type ObjectTypeRequest, StoreDescription } from "../replica/replica.ts";

/** The address below which a device stores the descriptions, which no server answers. */
const ORIGIN = "https://destack.internal";

/** The stored type descriptions of one scope, keyed by store format and digest. */
const StoredTypes = schema.object({
    /** The store format and digest these types belong to, absent when read before describe. */
    version: schema.string().exactOptional(),
    /** Whether every type of the store was stored, rather than a requested subset. */
    isWhole: schema.boolean(),
    /** The stored type descriptions. */
    types: schema.array(ObjectDescription),
});
/** The stored type descriptions of one scope. */
type StoredTypes = schema.Infer<typeof StoredTypes>;

/** The latest descriptions of stores and types that a device read for a person. */
export class ObjectDescriptionCache {
    /** The node toward the stores. */
    readonly #remote: Pick<ObjectRemote, "connection" | "describe" | "types">;
    /** The person the stores answer. */
    readonly #caller: Subject;
    /** The browser's storage, which has the descriptions. */
    readonly #storage: Environment<BrowserCapability>["storage"];
    /** The telemetry reporting unexpected background refresh failures. */
    readonly #scope: TelemetryScope;
    /** The signal stopping shared fetches when the device closes. */
    readonly #stopping = new AbortController();
    /** The background refreshes owned by this cache. */
    readonly #tasks = new TaskGroup(this.#stopping.signal);
    /** The last failed read in an outage. */
    #outage: PromiseRejectedResult | undefined;
    /** The text of each description stored since the device opened, by address. */
    readonly #stored = new Map<string, string>();
    /** The active store description digest of each scope. */
    readonly #digests = new Map<string, string>();
    /** The cached type record of each scope, read from browser storage once. */
    readonly #types = new Map<string, StoredTypes | null>();
    /** The in-flight server store refreshes, by scope. */
    readonly #refreshing = new Map<string, Promise<StoreDescription>>();
    /** The in-flight full type fetches, by scope, version and requested type keys. */
    readonly #fetchingTypes = new Map<string, Promise<ReadonlyMap<string, ObjectDescription>>>();

    /** Read the descriptions a node answers a person. */
    constructor(
        remote: Pick<ObjectRemote, "connection" | "describe" | "types">,
        caller: Subject,
        environment: Pick<Environment<BrowserCapability>, "storage" | "telemetry">,
    ) {
        // bind the remote, person, storage and telemetry scope
        this.#remote = remote;
        this.#caller = caller;
        this.#storage = environment.storage;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Stop background refreshes owned by this cache. */
    async close(): Promise<void> {
        // abort and drain background refreshes
        this.#stopping.abort();
        await this.#tasks.join().catch(() => undefined);
    }

    /** Describe a store from storage on first open, refreshing behind it. */
    async describe(scope: string, signal?: AbortSignal): Promise<StoreDescription> {
        // return the stored description once per worker open, while refreshing behind it
        const address = this.#address("stores", scope);
        const cached = await this.#read(address, StoreDescription);
        if (
            cached !== undefined &&
            !this.#stored.has(address.href) &&
            !this.#refreshing.has(scope)
        ) {
            this.#stored.set(address.href, JSON.stringify(cached));
            this.#digests.set(scope, cached.digest);
            const pending = this.#refreshStore(scope, address, cached);
            this.#tasks.run(async (running) => {
                try {
                    await pending;
                } catch (error) {
                    // report unexpected background failures, ignoring shutdown aborts and outages
                    if (!running.aborted && !Failure.isOutage(Failure.of(error))) {
                        this.#scope.captureException(error);
                    }
                }
            });

            return cached;
        }

        // join or start the shared server refresh, letting this caller abort independently
        const pending = this.#refreshing.get(scope) ?? this.#refreshStore(scope, address, cached);

        return await (signal === undefined ? pending : abortable(pending, signal));
    }

    /** Describe the types of a store, answering from storage when the store digest matches. */
    async types(
        scope: string,
        request: ObjectTypeRequest = {},
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        // read the single stored record for this scope and check whether it matches the active digest
        const digest = this.#digests.get(scope) ?? (await this.#storedDigest(scope));
        const version = digest === undefined ? undefined : ObjectDescriptionCache.#version(digest);
        const record = await this.#readTypes(scope);
        const isCurrent = version !== undefined && record?.version === version;
        const stored = isCurrent
            ? ObjectDescriptionCache.#index(record.types)
            : new Map<string, ObjectDescription>();
        const known = new Set(request.known);

        // answer from storage without a request when the current record covers every requested type
        if (isCurrent && ObjectDescriptionCache.#isCovered(record, stored, request, known)) {
            return [...stored].filter(([each]) => !known.has(each)).map(([, each]) => each);
        }

        // join or start one shared fetch on the cache's signal, then filter this caller's known set
        const key = ObjectDescriptionCache.#typeKey(scope, version, request);
        const pending =
            this.#fetchingTypes.get(key) ?? this.#fetchTypes(scope, version, key, request, stored);
        const full = await (signal === undefined ? pending : abortable(pending, signal));

        return [...full].filter(([each]) => !known.has(each)).map(([, each]) => each);
    }

    /** Read a scope's store description from the server, falling back to storage in an outage. */
    #refreshStore(
        scope: string,
        address: URL,
        cached: StoreDescription | undefined,
    ): Promise<StoreDescription> {
        // run the shared fetch on the cache's signal so one caller aborting does not fail joiners
        const pending = (async () => {
            // read from the server
            const answered = await this.#ask(() =>
                this.#remote.describe(scope, this.#stopping.signal),
            );
            if (answered.status === "fulfilled") {
                await this.#store(address, answered.value);
                this.#digests.set(scope, answered.value.digest);

                return answered.value;
            }
            const isOutage = Failure.isOutage(Failure.of(answered.reason));
            if (!isOutage || cached === undefined) {
                throw answered.reason;
            }
            this.#digests.set(scope, cached.digest);

            return cached;
        })().finally(() => {
            this.#refreshing.delete(scope);
        });
        this.#refreshing.set(scope, pending);

        return pending;
    }

    /** Fetch requested types from the server, falling back to storage in an outage. */
    #fetchTypes(
        scope: string,
        version: string | undefined,
        key: string,
        request: ObjectTypeRequest,
        starting: ReadonlyMap<string, ObjectDescription>,
    ): Promise<ReadonlyMap<string, ObjectDescription>> {
        // request every type missing from current storage, independent of any caller's known set
        const serverRequest: ObjectTypeRequest = {
            ...(request.types === undefined ? {} : { types: request.types }),
            ...(starting.size === 0 ? {} : { known: [...starting.keys()] }),
        };
        const pending = (async () => {
            // read from the server on the cache's signal, keeping starting types for the caller
            const answered = await this.#ask(() =>
                this.#remote.types(scope, serverRequest, this.#stopping.signal),
            );
            const current = await this.#readTypes(scope);
            if (answered.status === "fulfilled") {
                const full = new Map(starting);
                for (const each of answered.value) {
                    full.set(ObjectDescription.key(each), each);
                }

                // write only if the scope has not moved on to another store digest while reading
                const active = this.#digests.get(scope);
                const activeVersion =
                    active === undefined ? undefined : ObjectDescriptionCache.#version(active);
                if (activeVersion === undefined || activeVersion === version) {
                    const isSameVersion = current !== undefined && current.version === version;
                    const isPartial = request.types !== undefined || starting.size > 0;
                    const merged =
                        isSameVersion && isPartial
                            ? ObjectDescriptionCache.#index(current.types)
                            : new Map<string, ObjectDescription>();
                    for (const each of full.values()) {
                        merged.set(ObjectDescription.key(each), each);
                    }
                    const next: StoredTypes = {
                        ...(version === undefined ? {} : { version }),
                        isWhole: request.types === undefined || (isSameVersion && current.isWhole),
                        types: [...merged.values()],
                    };
                    this.#types.set(scope, next);
                    await this.#store(this.#address("types", scope), next);
                }

                return full;
            }

            // fall back to the stored record in an outage when it covers every requested type
            const isOutage = Failure.isOutage(Failure.of(answered.reason));
            const offline =
                isOutage && current !== undefined
                    ? ObjectDescriptionCache.#index(current.types)
                    : new Map<string, ObjectDescription>();
            const known = new Set(request.known);
            if (
                !isOutage ||
                current === undefined ||
                !ObjectDescriptionCache.#isCovered(current, offline, request, known)
            ) {
                throw answered.reason;
            }

            return offline;
        })().finally(() => {
            this.#fetchingTypes.delete(key);
        });
        this.#fetchingTypes.set(key, pending);

        return pending;
    }

    /** Report whether a stored record covers every type a request asks for. */
    static #isCovered(
        record: StoredTypes,
        indexed: ReadonlyMap<string, ObjectDescription>,
        request: ObjectTypeRequest,
        known: ReadonlySet<string>,
    ): boolean {
        if (request.types === undefined) {
            return record.isWhole;
        }

        return request.types.every((each) => {
            const key = ObjectTypeReference.key(each);

            return known.has(key) || indexed.has(key);
        });
    }

    /** Index type descriptions by their policy reference key. */
    static #index(types: readonly ObjectDescription[]): Map<string, ObjectDescription> {
        return new Map(types.map((each) => [ObjectDescription.key(each), each]));
    }

    /** Key an in-flight type fetch by its scope, store version and requested references. */
    static #typeKey(
        scope: string,
        version: string | undefined,
        request: ObjectTypeRequest,
    ): string {
        const listed =
            request.types === undefined
                ? "*"
                : request.types
                      .map((each) => ObjectTypeReference.key(each))
                      .toSorted()
                      .join(",");

        return `${scope}\0${version ?? ""}\0${listed}`;
    }

    /** Key a scope's stored types by both the store format and the store description digest. */
    static #version(digest: string): string {
        return `${STORE_FORMAT.tag}:${digest}`;
    }

    /** Read the stored store description digest of a scope, absent before the first describe. */
    async #storedDigest(scope: string): Promise<string | undefined> {
        // read the stored store description and cache its digest
        const cached = await this.#read(this.#address("stores", scope), StoreDescription);
        if (cached === undefined) {
            return undefined;
        }
        this.#digests.set(scope, cached.digest);

        return cached.digest;
    }

    /** Read the stored type record of a scope once from storage, reusing it in memory after. */
    async #readTypes(scope: string): Promise<StoredTypes | undefined> {
        // return the in-memory record once loaded from storage
        const cached = this.#types.get(scope);
        if (cached !== undefined) {
            return cached ?? undefined;
        }
        const stored = await this.#read(this.#address("types", scope), StoredTypes);
        this.#types.set(scope, stored ?? null);

        return stored;
    }

    /** Read from the server, failing at once in an outage until the connection is back. */
    async #ask<Value>(read: () => Promise<Value>): Promise<PromiseSettledResult<Value>> {
        // leave a server that gave the last read no answer
        if (this.#outage !== undefined && this.#remote.connection.value.status !== "online") {
            return this.#outage;
        }

        // read, noting an outage
        const [answered] = await Promise.allSettled([read()]);
        const isOutage =
            answered.status === "rejected" && Failure.isOutage(Failure.of(answered.reason));
        this.#outage = isOutage ? answered : undefined;

        return answered;
    }

    /** Read a stored value, absent for one that another engine stored in another shape. */
    async #read<Value>(address: URL, shape: schema.Schema<Value>): Promise<Value | undefined> {
        // read the stored text
        const cache = await this.#storage.cache(CACHE_NAMES.description);
        const stored = await cache.match(address.href);
        if (stored === undefined) {
            return undefined;
        }

        // read it in the shape of this engine
        const { data, error } = shape.safeParse(await stored.json());
        if (error !== undefined) {
            this.#scope.log.info("destack.client.description.unsupported", {
                "url.path": address.pathname,
                "exception.message": error.message,
            });
        }

        return data;
    }

    /** Store a value unless the stored text is the same. */
    async #store(address: URL, value: StoreDescription | StoredTypes): Promise<void> {
        // skip the same text
        const text = JSON.stringify(value);
        if (this.#stored.get(address.href) === text) {
            return;
        }

        // write the text
        const headers = { "content-type": "application/json" };
        try {
            const cache = await this.#storage.cache(CACHE_NAMES.description);
            await cache.put(address.href, new Response(text, { headers }));
            this.#stored.set(address.href, text);
        } catch (error) {
            // report a full disk, as the server answered
            globalThis.reportError(error);
        }
    }

    /** Write the address of a description of the person. */
    #address(...path: readonly string[]): URL {
        return new URL(
            `/${[this.#caller.id, ...path].map((each) => encodeURIComponent(each)).join("/")}/`,
            ORIGIN,
        );
    }
}
