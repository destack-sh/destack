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
    /** Ask the browser to keep the origin's storage under pressure, answering whether it will. */
    readonly persist: () => Promise<boolean>;
}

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
    }

    /** Remove the response at an address, answering whether there was one. */
    async delete(address: string): Promise<boolean> {
        return this.#responses.delete(address);
    }

    /** List the addresses, oldest first. */
    async keys(): Promise<readonly { readonly url: string }[]> {
        return [...this.#responses.keys()].map((url) => ({ url }));
    }
}
