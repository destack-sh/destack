import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { FileResponse, VERSION_PARAMETER } from "@destack/package/file";
import { present } from "@destack/schema";
import { CACHE_NAMES } from "../replica/cache.ts";

export * from "../replica/cache.ts";

/** The start of the name of a cache with files. */
const CACHE_PREFIX = `${CACHE_NAMES.file}.`;

/** The name of an origin's first cache, the same for each page and worker that stores at once. */
const FIRST_CACHE = `${CACHE_PREFIX}0`;

/** The path below which an origin's files stand by their version. */
const VERSION_PATH = "/.destack/version/";

/** The most bytes an origin stores before unused files go: 1 GiB, about 500 photos of 2 MB. */
const ORIGIN_BYTES = 1024 * 1024 * 1024;

/** The largest file a device stores as it is read: 64 MiB, so one film leaves the photos. */
const READ_BYTES = 64 * 1024 * 1024;

/** How long a cache takes new files at least: a day, so a large database leaves the day's files. */
const CACHE_MILLISECONDS = 24 * 60 * 60_000;

/** A stored file with its place. */
interface StoredFile {
    /** The name of the cache that has the file. */
    readonly name: string;
    /** The key of the file in the cache. */
    readonly key: string;
    /** The file. */
    readonly file: Response;
}

/**
 * The files a device stores, as `DeviceReplica` has its objects: photos, code, fonts and texts.
 *
 * Two caches have the files, and a file moves to the newer one when it is used.
 * Removing the older one removes the unused files without listing them.
 */
export class DeviceCache {
    /** The browser's caches, the network, and the clock of when a cache was created. */
    readonly #environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">;
    /** List the addresses of the files that stay past the limit. */
    readonly #required: () => Promise<readonly string[]>;
    /** The removal of files past the limit, once per run of the worker. */
    #evicting: Promise<void> | undefined;

    /** Read and store files in a browser. */
    constructor(
        environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">,
        required: () => Promise<readonly string[]> = async () => [],
    ) {
        this.#environment = environment;
        this.#required = required;
    }

    /** Read the version of an address, undefined for one without. */
    static version(address: URL): string | undefined {
        return address.searchParams.get(VERSION_PARAMETER) ?? undefined;
    }

    /** Answer a request from the device or its server, storing the file while `waitUntil` waits. */
    async fetch(request: Request, waitUntil: (work: Promise<unknown>) => void): Promise<Response> {
        // answer an immutable file from the device
        const address = new URL(request.url);
        const stored = await this.#find(address);
        if (stored !== undefined && FileResponse.caching(stored.file.headers) === "immutable") {
            return await this.#respond(request, stored, waitUntil);
        }

        // read any other from its server, and as stored while the server fails
        const { network } = this.#environment;
        const [requested] = await Promise.allSettled([network.fetch(request)]);
        const isFailed = requested.status === "rejected" || requested.value.status >= 500;
        if (isFailed && stored !== undefined && !request.signal.aborted) {
            return await this.#respond(request, stored, waitUntil);
        }
        // report the failure without a stored one
        else if (requested.status === "rejected") {
            throw requested.reason;
        }
        const answered = requested.value;

        // store a whole file its server lets a device store, unless it has this version
        const isWhole = answered.status === 200 && request.method === "GET";
        const etag = answered.headers.get("etag");
        const isStored = etag !== null && etag === stored?.file.headers.get("etag");
        if (isWhole && FileResponse.caching(answered.headers) !== undefined) {
            waitUntil(isStored ? this.#move(stored) : this.#add(address, answered.clone()));
        }

        return answered;
    }

    /** Store the file of an address ahead of use. */
    async load(address: string, signal: AbortSignal): Promise<void> {
        // read the browser's own cache first, at low priority
        const work: Promise<unknown>[] = [];
        const request = new Request(address, { cache: "force-cache", priority: "low", signal });
        const answered = await this.fetch(request, (each) => void work.push(each));

        // refuse a missing file
        if (!answered.ok) {
            throw Failure.error(await Failure.read(answered));
        }

        // wait until the file is stored
        await answered.body?.cancel();
        await Promise.all(work);
    }

    /** Store a file this device made at an address of its server. */
    async put(address: URL, response: Response): Promise<void> {
        await this.#store(keyOf(address, response.headers), response);
    }

    /** Read the stored file of an address, by its version first. */
    async match(address: URL): Promise<Response | undefined> {
        return (await this.#find(address))?.file;
    }

    /** Remove the older cache once the origin stores too much, and start a new one. */
    async evict(): Promise<void> {
        // leave a small store, and the files of the last day
        const { clock, storage } = this.#environment;
        const names = await this.#caches();
        const [current, ...older] = names;
        const age = clock.now() - createdAt(current);
        if (age < CACHE_MILLISECONDS || (await storage.usage()) <= ORIGIN_BYTES) {
            return;
        }

        // move the files that stay out of the older cache
        const required = older.length === 0 ? [] : await this.#required();
        for (const address of required) {
            const stored = await this.#find(new URL(address));
            if (stored !== undefined) {
                await this.#move(stored);
            }
        }

        // remove it, and store new files in a new one
        const created = `${CACHE_PREFIX}${clock.now()}`;
        await storage.cache(created);
        for (const name of older) {
            await storage.deleteCache(name);
        }
    }

    /** Find the stored file of an address, in the newest cache that has one. */
    async #find(address: URL): Promise<StoredFile | undefined> {
        // look for the version before the address in each cache
        const version = DeviceCache.version(address);
        const versioned = version === undefined ? [] : [versionKey(address, version)];
        for (const name of await this.#caches()) {
            const cache = await this.#environment.storage.cache(name);
            for (const key of [...versioned, address.href]) {
                const file = await cache.match(key);
                if (file !== undefined) {
                    return { name, key, file };
                }
            }
        }

        return undefined;
    }

    /** Move a stored file to the current cache. */
    async #move({ name, key, file }: StoredFile): Promise<void> {
        // leave a file of the current cache
        const moved = file.clone();
        const [current] = await this.#caches();
        if (name === current) {
            return;
        }

        // write it there, and delete it from the older cache
        await this.#store(key, moved);
        const older = await this.#environment.storage.cache(name);
        await older.delete(key);
    }

    /** Answer a request with a stored file, as the one used last. */
    async #respond(
        request: Request,
        stored: StoredFile,
        waitUntil: (work: Promise<unknown>) => void,
    ): Promise<Response> {
        // move the file out of the older cache
        const { file } = stored;
        waitUntil(this.#move(stored));

        // answer the whole file as it is stored
        if (!request.headers.has("range")) {
            return file;
        }

        // answer a range of it
        const body = await file.blob();

        return FileResponse.of(request, file.headers, body.size, ({ offset, length }) =>
            body.slice(offset, offset + length),
        );
    }

    /** Store the file a server answered, unless it is too large. */
    async #add(address: URL, answered: Response): Promise<void> {
        // read its bytes up to the limit, as a streamed answer does not say its size
        const reader = present(answered.body, "the body of a whole file").getReader();
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let size = 0;
        while (size <= READ_BYTES) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            parts.push(value);
            size += value.byteLength;
        }

        // leave one that is larger
        if (size > READ_BYTES) {
            await reader.cancel();

            return;
        }

        // store it with its size, as the browser decompressed it
        const headers = new Headers(answered.headers);
        headers.delete("content-encoding");
        headers.set("content-length", String(size));
        await this.#store(keyOf(address, headers), new Response(new Blob(parts), { headers }));

        // make room once per run
        this.#evicting ??= this.evict();
        await this.#evicting;
    }

    /** Store a file in the current cache. */
    async #store(key: string, file: Response): Promise<void> {
        const [current] = await this.#caches();
        const cache = await this.#environment.storage.cache(current);
        await cache.put(key, file);
    }

    /** List the names of the caches, newest first, as another page or worker may change them. */
    async #caches(): Promise<readonly [string, ...string[]]> {
        // sort them by the time in the name
        const { storage } = this.#environment;
        const [current = FIRST_CACHE, ...older] = (await storage.cacheNames())
            .filter((name) => name.startsWith(CACHE_PREFIX))
            .toSorted((left, right) => createdAt(right) - createdAt(left));

        return [current, ...older];
    }
}

/** Read when a cache was created from its name, 0 for an origin's first. */
function createdAt(name: string): number {
    return Number(name.slice(CACHE_PREFIX.length));
}

/** Write the key of a file: the version of an immutable one, else its address. */
function keyOf(address: URL, headers: Headers): string {
    const version = DeviceCache.version(address);
    const isImmutable = FileResponse.caching(headers) === "immutable";

    return version !== undefined && isImmutable ? versionKey(address, version) : address.href;
}

/** Write the key of a version, apart for each origin. */
function versionKey({ origin }: URL, version: string): string {
    return `${origin}${VERSION_PATH}${encodeURIComponent(version)}`;
}
