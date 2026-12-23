import type { BrowserEnvironment, StorageArea } from "@destack/environment/browser";
import { schema, Uuid } from "@destack/schema";

/** The key of a browser tab's window in its session, which a duplicated tab copies. */
const SESSION_KEY = "destack.window";

/** The key by which the desktop asks a window's first page to open where the window was. */
const OPENING_KEY = "destack.window.opening";

/** The most windows a device keeps: 20 of some 40 KB fill 0.8 of the 5 MB browsers store. */
const MAX_WINDOWS = 20;

/** The values of a window by key. */
const Values = schema.record(schema.string(), schema.string());

/** The identifiers of a person's windows, the last used first. */
const Windows = schema.array(schema.string());

/** What a window reads and writes to keep its values on the device. */
export type WindowEnvironment = Pick<BrowserEnvironment, "storage" | "locks" | "random">;

/** The values a person's window keeps on the device, across reloads and restarts. */
export class WindowStorage implements StorageArea {
    /** The person's area of the device. */
    readonly #area: PersonArea;
    /** The window's identifier. */
    readonly #id: string;
    /** The values by key. */
    #values: Readonly<Record<string, string>>;
    /** Whether the desktop opened a window again, which goes on where it was. */
    readonly isReopened: boolean;

    /** Keep the values of a window in a person's area. */
    private constructor(
        area: PersonArea,
        id: string,
        values: Readonly<Record<string, string>>,
        isReopened: boolean,
    ) {
        // take the area, the window and how it opened
        this.#area = area;
        this.#id = id;
        this.#values = values;
        this.isReopened = isReopened;
    }

    /**
     * Open the window of a browser tab for a person, until the signal aborts.
     *
     * A tab reopens its own window, and a duplicated tab starts with a copy of it.
     * A new tab reopens the window used last while the person has no other window open.
     */
    static async open(
        user: string,
        environment: WindowEnvironment,
        signal: AbortSignal,
    ): Promise<WindowStorage> {
        // let one tab at a time choose its window
        const { storage, locks, random } = environment;
        const area = new PersonArea(user, storage.local);

        return await locks.request(`${area.key}/open`, { signal }, async () => {
            // read the tab's own window, else the last one while none is open
            const own = storage.session.getItem(SESSION_KEY) ?? undefined;
            const from = own ?? (await area.last(locks));

            // take it unless another tab has it, else start a new one with its values
            const isTaken = from !== undefined && (await area.take(from, locks, signal));
            const id = isTaken ? from : Uuid.v4(random);
            if (!isTaken) {
                await area.take(id, locks, signal);
            }
            storage.session.setItem(SESSION_KEY, id);

            // go on where the window was once, on the first page the desktop opens it with
            const values = from === undefined ? {} : area.read(from);
            const isOpening = storage.session.getItem(OPENING_KEY) !== null;
            storage.session.removeItem(OPENING_KEY);
            const isReopened = isOpening && isTaken && Object.keys(values).length > 0;

            return new WindowStorage(area, id, values, isReopened);
        });
    }

    /** Read a key's value, null without one. */
    getItem(key: string): string | null {
        return this.#values[key] ?? null;
    }

    /** Write a key's value. */
    setItem(key: string, value: string): void {
        this.#write({ ...this.#values, [key]: value });
    }

    /** Remove a key and its value. */
    removeItem(key: string): void {
        this.#write(
            Object.fromEntries(Object.entries(this.#values).filter(([each]) => each !== key)),
        );
    }

    /** Write every value. */
    #write(values: Readonly<Record<string, string>>): void {
        this.#values = values;
        this.#area.write(this.#id, values);
    }
}

/** The windows of one person on the device. */
class PersonArea {
    /** The key of the person's windows, which starts the key of each. */
    readonly key: string;
    /** The device's storage. */
    readonly #local: StorageArea;

    /** Keep a person's windows in the device's storage. */
    constructor(user: string, local: StorageArea) {
        this.key = `destack.window/${user}`;
        this.#local = local;
    }

    /** Read a window's values, none before its first write. */
    read(id: string): Readonly<Record<string, string>> {
        const stored = this.#local.getItem(`${this.key}/${id}`);

        return stored === null ? {} : Values.parse(JSON.parse(stored));
    }

    /** Write a window's values as the one used last, removing the oldest beyond the most. */
    write(id: string, values: Readonly<Record<string, string>>): void {
        // remove the oldest before writing, to make room
        const windows = this.#windows();
        const used = [id, ...windows.filter((each) => each !== id)];
        for (const each of used.slice(MAX_WINDOWS)) {
            this.#local.removeItem(`${this.key}/${each}`);
        }

        // write the values, and the order where it changed
        this.#local.setItem(`${this.key}/${id}`, JSON.stringify(values));
        if (windows[0] !== id) {
            this.#local.setItem(this.key, JSON.stringify(used.slice(0, MAX_WINDOWS)));
        }
    }

    /** Find the window used last, none while another one is open. */
    async last(locks: WindowEnvironment["locks"]): Promise<string | undefined> {
        // ask for each window's lock, letting it go at once
        const windows = this.#windows();
        const closed = await Promise.all(
            windows.map((id) =>
                locks.request(
                    `${this.key}/${id}`,
                    { ifAvailable: true },
                    async (lock) => lock !== null,
                ),
            ),
        );

        return closed.every(Boolean) ? windows[0] : undefined;
    }

    /** Take a window until the signal aborts, answering whether it was free. */
    async take(
        id: string,
        locks: WindowEnvironment["locks"],
        signal: AbortSignal,
    ): Promise<boolean> {
        const { promise: taken, resolve, reject } = Promise.withResolvers<boolean>();
        locks
            .request(`${this.key}/${id}`, { ifAvailable: true }, async (lock) => {
                // tell whether it was free, then keep it until the abort
                resolve(lock !== null);
                if (lock !== null && !signal.aborted) {
                    await aborted(signal);
                }
            })
            .catch(reject);

        return await taken;
    }

    /** List the windows, the last used first. */
    #windows(): readonly string[] {
        const stored = this.#local.getItem(this.key);

        return stored === null ? [] : Windows.parse(JSON.parse(stored));
    }
}

/** Wait until a signal aborts. */
async function aborted(signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => resolve(), { once: true });
    await promise;
}
