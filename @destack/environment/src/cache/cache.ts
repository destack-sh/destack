import type { Attributes, UpDownCounter } from "@opentelemetry/api";
import { ENVIRONMENT_SCOPE } from "../telemetry/runner.ts";
import type { Telemetry } from "../telemetry/telemetry.ts";

/** How a cache answered a take: a stored value, a read already running, or a new value. */
export type CacheResult = "hit" | "shared" | "miss";

/** Values by key up to a total weight, the least recently used dropped first, counted by name. */
export class Cache<Value> {
    /** The most weight the stored values have together. */
    readonly #capacity: number;
    /** Weigh a value and its key, one by default. */
    readonly #weigh: (key: string, value: Value) => number;
    /** Release a value dropped past the capacity, such as a prepared statement. */
    readonly #evicted: ((value: Value) => void) | undefined;
    /** The values with their weights, least recently used first. */
    readonly #values = new Map<string, { readonly value: Value; readonly weight: number }>();
    /** The running reads by key, which `load` joins and stores. */
    readonly #reads = new Map<string, Promise<Value>>();
    /** The weight of the stored values. */
    readonly #weight: CacheWeight;
    /** The takes, by how the cache answered them. */
    readonly #requests;
    /** The values dropped to stay within the capacity. */
    readonly #evictions;
    /** The attributes of each answer, built once. */
    readonly #answers: Readonly<Record<CacheResult, Readonly<Record<string, string>>>>;
    /** The cache's name attribute. */
    readonly #named: Readonly<Record<string, string>>;

    /** Store values up to a total weight, counting takes and evictions by the cache's name. */
    constructor(options: {
        /** The cache's name on its signals. */
        readonly name: string;
        /** The most weight the stored values have together. */
        readonly capacity: number;
        /** The telemetry counting its takes, evictions and weight. */
        readonly telemetry: Pick<Telemetry, "meters" | "finalizers">;
        /** Weigh a value and its key, one by default. */
        readonly weigh?: (key: string, value: Value) => number;
        /** Release a value dropped past the capacity. */
        readonly evicted?: (value: Value) => void;
    }) {
        // take the bounds, and declare the takes and evictions by the cache's name
        const { name, telemetry } = options;
        this.#capacity = options.capacity;
        this.#weigh = options.weigh ?? (() => 1);
        this.#evicted = options.evicted;
        this.#named = { "destack.cache.name": name };
        this.#answers = {
            hit: { "destack.cache.name": name, "destack.cache.result": "hit" },
            shared: { "destack.cache.name": name, "destack.cache.result": "shared" },
            miss: { "destack.cache.name": name, "destack.cache.result": "miss" },
        };
        const meter = telemetry.meters.getMeter(ENVIRONMENT_SCOPE);
        this.#requests = meter.createCounter("destack.cache.requests", { unit: "{request}" });
        this.#evictions = meter.createCounter("destack.cache.evictions", { unit: "{entry}" });

        // count the weight until the cache is collected, as an evicted object clears nothing
        const weights = meter.createUpDownCounter("destack.cache.weight", { unit: "{weight}" });
        const weight = new CacheWeight(weights, this.#named);
        this.#weight = weight;
        telemetry.finalizers.register(this, () => weight.clear());
    }

    /** Read a key's value, marking it used last. */
    get(key: string): Value | undefined {
        // move a kept value to the recent end
        const kept = this.#values.get(key);
        if (kept === undefined) {
            return undefined;
        }
        this.#values.delete(key);
        this.#values.set(key, kept);

        return kept.value;
    }

    /** Take a key's value, creating and storing it the first time, counted as a hit or a miss. */
    take(key: string, create: () => Value): Value {
        // reuse the key's value, else create and keep it
        const kept = this.get(key);
        this.count(kept === undefined ? "miss" : "hit");
        if (kept !== undefined) {
            return kept;
        }
        const created = create();
        this.set(key, created);

        return created;
    }

    /** Load a key's value once: the stored one, a running read's, or a new one to store. */
    load(key: string, read: () => Promise<Value>): Promise<Value> {
        // answer the stored value
        const kept = this.get(key);
        if (kept !== undefined) {
            this.count("hit");

            return Promise.resolve(kept);
        }

        // join a running read
        const running = this.#reads.get(key);
        if (running !== undefined) {
            this.count("shared");

            return running;
        }

        // start one, storing its value unless a set, delete or clear passed it
        this.count("miss");
        const reading: Promise<Value> = read().then(
            (value) => {
                if (this.#reads.get(key) === reading) {
                    this.set(key, value);
                }

                return value;
            },
            (error: unknown) => {
                if (this.#reads.get(key) === reading) {
                    this.#reads.delete(key);
                }
                throw error;
            },
        );
        this.#reads.set(key, reading);

        return reading;
    }

    /** Store a key's value last, dropping the least recently used past the capacity. */
    set(key: string, value: Value): void {
        // replace the key's value
        this.delete(key);
        const weight = this.#weigh(key, value);
        this.#values.set(key, { value, weight });
        this.#weight.add(weight);

        // drop the oldest past the capacity
        for (const [oldest, kept] of this.#values) {
            if (this.#weight.total <= this.#capacity) {
                break;
            }
            this.#values.delete(oldest);
            this.#weight.add(-kept.weight);
            this.#evicted?.(kept.value);
            this.#evictions.add(1, this.#named);
        }
    }

    /** Drop a key's value without releasing it, and forget its running read. */
    delete(key: string): void {
        this.#reads.delete(key);
        const kept = this.#values.get(key);
        if (kept !== undefined) {
            this.#values.delete(key);
            this.#weight.add(-kept.weight);
        }
    }

    /** List the stored values, least recently used first. */
    values(): Value[] {
        return [...this.#values.values()].map((kept) => kept.value);
    }

    /** Drop every value without releasing it, and forget the running reads. */
    clear(): void {
        this.#reads.clear();
        this.#values.clear();
        this.#weight.clear();
    }

    /** Count a take a wrapping cache answered itself, such as a shared read. */
    count(result: CacheResult): void {
        this.#requests.add(1, this.#answers[result]);
    }
}

/** The weight of one cache's values, apart from the cache so that it outlives it. */
class CacheWeight {
    /** The weight of the values stored now. */
    total = 0;
    /** The weight of every cache of the meter. */
    readonly #counter: UpDownCounter;
    /** The cache's name attribute. */
    readonly #named: Attributes;

    /** Count a cache's weight by its name. */
    constructor(counter: UpDownCounter, named: Attributes) {
        this.#counter = counter;
        this.#named = named;
    }

    /** Add a stored value's weight, negative for a dropped one. */
    add(weight: number): void {
        this.total += weight;
        this.#counter.add(weight, this.#named);
    }

    /** Take the whole weight back. */
    clear(): void {
        this.add(-this.total);
    }
}
