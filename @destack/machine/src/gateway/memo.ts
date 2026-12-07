/** Reads by key, each run once. */
export class Memo<Value> {
    /** The reads started, by key. */
    readonly #reads = new Map<string, Promise<Value>>();

    /** Read a key's value once. */
    read(key: string, read: () => Promise<Value>): Promise<Value> {
        // reuse the read, forgetting a failed one
        let found = this.#reads.get(key);
        if (found === undefined) {
            found = read();
            this.#reads.set(key, found);
            found.catch(() => this.#reads.delete(key));
        }

        return found;
    }
}
