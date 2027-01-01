/** A key-value area of a browser's storage, as Web Storage keeps it. */
export interface StorageArea {
    /** Read a key's value, null without one. */
    readonly getItem: (key: string) => string | null;
    /** Write a key's value. */
    readonly setItem: (key: string, value: string) => void;
    /** Remove a key and its value. */
    readonly removeItem: (key: string) => void;
}

/** Responses a browser stores by address, as the Service Workers standard's `Cache` has them. */
export interface ResponseCache {
    /** Read the response at an address, undefined without one. */
    readonly match: (address: string) => Promise<Response | undefined>;
    /** Store a response at an address, as the newest one. */
    readonly put: (address: string, response: Response) => Promise<void>;
    /** Remove the response at an address, answering whether there was one. */
    readonly delete: (address: string) => Promise<boolean>;
    /** List the addresses, oldest first. */
    readonly keys: () => Promise<readonly { readonly url: string }[]>;
}

/** A browser's storage: Web Storage's areas, response caches and the storage's persistence. */
export interface Storage {
    /** The origin's area, which every browser tab of it shares. */
    readonly local: StorageArea;
    /** The browser tab's own area, which its reloads keep. */
    readonly session: StorageArea;
    /** Open one of the origin's caches of responses, which its pages and workers share. */
    readonly cache: (name: string) => Promise<ResponseCache>;
    /** List the names of the origin's caches. */
    readonly cacheNames: () => Promise<readonly string[]>;
    /** Delete one of the origin's caches, answering whether there was one. */
    readonly deleteCache: (name: string) => Promise<boolean>;
    /** Estimate how many bytes the origin stores. */
    readonly usage: () => Promise<number>;
    /** Ask the browser to keep the origin's storage under pressure, answering whether it will. */
    readonly persist: () => Promise<boolean>;
}

/** The most bytes Chromium lists of a cache (kMaxQueryCacheResultBytes). */
const LIST_BYTES = 10 * 1024 * 1024;

/** Key-value storages. */
export const Storage: { readonly system: Storage } = {
    /** The browser's local and session storage, its caches and its storage manager. */
    system: {
        local: {
            getItem: (key) => localStorage.getItem(key),
            setItem: (key, value) => localStorage.setItem(key, value),
            removeItem: (key) => localStorage.removeItem(key),
        },
        session: {
            getItem: (key) => sessionStorage.getItem(key),
            setItem: (key, value) => sessionStorage.setItem(key, value),
            removeItem: (key) => sessionStorage.removeItem(key),
        },
        cache: (name) => caches.open(name),
        cacheNames: () => caches.keys(),
        deleteCache: (name) => caches.delete(name),
        usage: async () => (await navigator.storage.estimate()).usage ?? 0,
        persist: () => navigator.storage.persist(),
    },
};

/** A key-value area kept in memory, such as a simulated or embedded page's. */
export class MemoryStorageArea implements StorageArea {
    /** The stored values by key. */
    readonly #values = new Map<string, string>();

    /** Read a key's value, null without one. */
    getItem(key: string): string | null {
        return this.#values.get(key) ?? null;
    }

    /** Write a key's value. */
    setItem(key: string, value: string): void {
        this.#values.set(key, value);
    }

    /** Remove a key and its value. */
    removeItem(key: string): void {
        this.#values.delete(key);
    }
}

/** A cache of responses in memory, such as a simulated page's. */
export class MemoryResponseCache implements ResponseCache {
    /** The responses by address, oldest first. */
    readonly #responses = new Map<string, Response>();
    /** The size of each body, by address. */
    readonly #sizes = new Map<string, number>();

    /** How many bytes the bodies have. */
    get size(): number {
        return [...this.#sizes.values()].reduce((total, size) => total + size, 0);
    }

    /** Read the response at an address, undefined without one. */
    async match(address: string): Promise<Response | undefined> {
        return this.#responses.get(address)?.clone();
    }

    /** Store a response at an address, as the newest one. */
    async put(address: string, response: Response): Promise<void> {
        // read it to its end, as a browser stores whole responses
        const body = await response.blob();
        this.#responses.delete(address);
        this.#responses.set(address, new Response(body, { headers: response.headers }));
        this.#sizes.set(address, body.size);
    }

    /** Remove the response at an address, answering whether there was one. */
    async delete(address: string): Promise<boolean> {
        this.#sizes.delete(address);

        return this.#responses.delete(address);
    }

    /** List the addresses, oldest first, refusing a long list as Chromium does. */
    async keys(): Promise<readonly { readonly url: string }[]> {
        const urls = [...this.#responses.keys()];
        if (urls.reduce((total, url) => total + url.length, 0) > LIST_BYTES) {
            throw new DOMException("Operation too large.", "AbortError");
        }

        return urls.map((url) => ({ url }));
    }
}
