import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { FileResponse, VERSION_PARAMETER } from "@destack/package/file";
import { present } from "@destack/schema";

/** The name of the browser's cache that has the files. */
const CACHE_NAME = "destack.device";

/** The path below which an origin's files stand by their version. */
const VERSION_PATH = "/.destack/version/";

/** The most bytes a device stores: 1 GiB, about 500 photos of 2 MB. */
const CACHE_BYTES = 1024 * 1024 * 1024;

/** The largest file a device stores as it is read: 64 MiB, so one film leaves the photos. */
const READ_BYTES = 64 * 1024 * 1024;

/** How long a file counts as just used: a day, so its use is written once a day. */
const USED_MILLISECONDS = 24 * 60 * 60_000;

/** The files a device stores, as `DeviceReplica` has its objects: photos, code, fonts and texts. */
export class DeviceCache {
    /** The browser's caches, the network, and the clock of when a file was used. */
    readonly #environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">;
    /** List the addresses of the files that stay past the limit. */
    readonly #required: () => Promise<readonly string[]>;
    /** The removal of files past the limit, once per run of the worker. */
    #trimming: Promise<void> | undefined;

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
        const stored = await this.match(address);
        if (stored !== undefined && FileResponse.caching(stored.headers) === "immutable") {
            return await this.#respond(request, address, stored, waitUntil);
        }

        // read any other from its server, and as stored while the server fails
        const { network } = this.#environment;
        const [requested] = await Promise.allSettled([network.fetch(request)]);
        const isFailed = requested.status === "rejected" || requested.value.status >= 500;
        if (isFailed && stored !== undefined && !request.signal.aborted) {
            return await this.#respond(request, address, stored, waitUntil);
        }
        // report the failure without a stored one
        else if (requested.status === "rejected") {
            throw requested.reason;
        }
        const answered = requested.value;

        // store a whole file its server lets a device store, unless it has this version
        const isWhole = answered.status === 200 && request.method === "GET";
        const etag = answered.headers.get("etag");
        const isStored = etag !== null && etag === stored?.headers.get("etag");
        if (isWhole && !isStored && FileResponse.caching(answered.headers) !== undefined) {
            waitUntil(this.#add(address, answered.clone()));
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
        await this.#store(keyOf(address, response.headers), response.body, response.headers);
    }

    /** Read the stored file of an address, by its version first. */
    async match(address: URL): Promise<Response | undefined> {
        // read the file by the version
        const cache = await this.#open();
        const version = DeviceCache.version(address);
        const versioned =
            version === undefined ? undefined : await cache.match(versionKey(address, version));

        return versioned ?? (await cache.match(address.href));
    }

    /** Delete the stored file of an address. */
    async delete(address: URL): Promise<void> {
        const cache = await this.#open();
        await cache.delete(address.href);
    }

    /** Read the stored files below an address. */
    async list(address: string): Promise<Response[]> {
        // match the keys by their start
        const cache = await this.#open();
        const keys = await cache.keys();
        const files = await Promise.all(
            keys.filter(({ url }) => url.startsWith(address)).map(({ url }) => cache.match(url)),
        );

        return files.filter((each) => each !== undefined);
    }

    /** Remove the files unused the longest until the rest fits. */
    async trim(): Promise<void> {
        // read when each file was used, and its size
        const cache = await this.#open();
        const keys = await cache.keys();
        const files = await Promise.all(
            keys.map(async ({ url }) => {
                const { headers } = present(await cache.match(url), `the stored file '${url}'`);
                const used = Date.parse(headers.get("date") ?? "");

                return { url, used, size: Number(headers.get("content-length")) };
            }),
        );

        // remove each one past the limit, counted from the one used last
        const required = new Set(
            (await this.#required()).flatMap((each) => {
                const address = new URL(each);
                const version = DeviceCache.version(address);

                return version === undefined ? [each] : [each, versionKey(address, version)];
            }),
        );
        let total = 0;
        for (const { url, size } of files.toSorted((left, right) => right.used - left.used)) {
            total += size;
            if (total > CACHE_BYTES && !required.has(url)) {
                await cache.delete(url);
            }
        }
    }

    /** Answer a request with a stored file, writing once a day that it was used. */
    async #respond(
        request: Request,
        address: URL,
        stored: Response,
        waitUntil: (work: Promise<unknown>) => void,
    ): Promise<Response> {
        // write that it was used
        const { headers } = stored;
        const used = Date.parse(headers.get("date") ?? "");
        if (this.#environment.clock.now() - used > USED_MILLISECONDS) {
            waitUntil(this.#store(keyOf(address, headers), stored.clone().body, headers));
        }

        // answer the whole file as it is stored
        if (!request.headers.has("range")) {
            return stored;
        }

        // answer a range of it
        const body = await stored.blob();

        return FileResponse.of(request, headers, body.size, ({ offset, length }) =>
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
        await this.#store(keyOf(address, headers), new Blob(parts), headers);

        // make room once per run
        this.#trimming ??= this.trim();
        await this.#trimming;
    }

    /** Store a file as the one used last. */
    async #store(key: string, body: BodyInit | null, described: Headers): Promise<void> {
        // write when it was used beside what describes it
        const headers = new Headers(described);
        headers.set("date", new Date(this.#environment.clock.now()).toUTCString());

        // replace the one before
        const cache = await this.#open();
        await cache.put(key, new Response(body, { headers }));
    }

    /** Open the browser's cache. */
    async #open(): ReturnType<Environment<BrowserCapability>["storage"]["cache"]> {
        return await this.#environment.storage.cache(CACHE_NAME);
    }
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
