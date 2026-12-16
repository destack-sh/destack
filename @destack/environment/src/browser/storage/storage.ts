/** A key-value area of a browser's storage, as Web Storage keeps it. */
export interface StorageArea {
    /** Read a key's value, null without one. */
    readonly getItem: (key: string) => string | null;
    /** Write a key's value. */
    readonly setItem: (key: string, value: string) => void;
    /** Remove a key and its value. */
    readonly removeItem: (key: string) => void;
}

/** A browser's storage: Web Storage's two areas and the Storage Standard's persistence. */
export interface Storage {
    /** The origin's area, which every browser tab of it shares. */
    readonly local: StorageArea;
    /** The browser tab's own area, which its reloads keep. */
    readonly session: StorageArea;
    /** Ask the browser to keep the origin's storage under pressure, answering whether it will. */
    readonly persist: () => Promise<boolean>;
}

/** Key-value storages. */
export const Storage: { readonly system: Storage } = {
    /** The browser's local and session storage and its storage manager. */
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
