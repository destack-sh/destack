import { nth, found } from "@destack/schema";

/** A current value with change notifications. */
export class Observable<Value> {
    /** Resubscribe after each completed subscription until cancelled. */
    static async *observe<Value>(
        open: (signal: AbortSignal) => Promise<AsyncIterable<Value>>,
        signal: AbortSignal,
    ): AsyncGenerator<Value> {
        while (!signal.aborted) {
            // yield each value of the subscription
            let isReceived = false;
            for await (const value of await open(signal)) {
                isReceived = true;
                yield value;
            }

            // reject a subscription that ends without its snapshot
            if (!isReceived && !signal.aborted) {
                throw new Error("snapshot subscription closed without a value");
            }
        }
        signal.throwIfAborted();
    }

    /** Yield the latest values of several streams, once each has one. */
    static async *latest<Value, Combined>(
        streams: readonly AsyncIterator<Value>[],
        combine: (values: readonly Value[]) => Combined,
    ): AsyncGenerator<Combined> {
        // combine nothing at once
        if (streams.length === 0) {
            yield combine([]);

            return;
        }

        // race the streams for their next values
        const values = new Map<number, Value>();
        const next = (index: number) =>
            nth(streams, index)
                .next()
                .then((result) => ({ index, result }));
        const pending = new Map(streams.map((_, index) => [index, next(index)]));
        try {
            while (pending.size > 0) {
                // yield once every stream has a value
                const { index, result } = await Promise.race(pending.values());
                if (result.done === true) {
                    pending.delete(index);
                } else {
                    values.set(index, result.value);
                    if (values.size === streams.length) {
                        yield combine(streams.map((_, position) => found(values, position)));
                    }
                    pending.set(index, next(index));
                }
            }
        } finally {
            // drop the reads the reader left
            for (const reading of pending.values()) {
                reading.catch(() => undefined);
            }

            // end each stream, after the read it still waits for
            for (const stream of streams) {
                stream.return?.().catch(() => undefined);
            }
        }
    }

    /** The latest value. */
    #value: Value;
    /** The current change number. */
    #revision = 0;
    /** Whether the producer has stopped. */
    #isClosed = false;
    /** The waiting subscribers. */
    readonly #subscribers = new Set<() => void>();

    /** Create the observable. */
    constructor(value: Value) {
        this.#value = value;
    }

    /** The latest value. */
    get value(): Value {
        return this.#value;
    }

    /** Set the value. */
    set(value: Value): void {
        // reject values after close
        if (this.#isClosed) {
            throw new Error("observable is closed");
        }

        // wake the subscribers
        this.#value = value;
        this.#revision++;
        for (const wake of this.#subscribers) {
            wake();
        }
    }

    /** Set the value only when it differs, waking the subscribers only then. */
    setIfChanged(value: Value): void {
        if (value !== this.#value) {
            this.set(value);
        }
    }

    /** Take each value of another observable until the signal aborts. */
    async follow(source: Observable<Value>, signal: AbortSignal): Promise<void> {
        for await (const value of source.watch(signal)) {
            this.setIfChanged(value);
        }
    }

    /** Wait until the value meets a predicate, refusing with the signal's reason once it aborts. */
    async until(isMet: (value: Value) => boolean, signal: AbortSignal): Promise<Value> {
        for await (const value of this.watch(signal)) {
            if (isMet(value)) {
                return value;
            }
        }

        throw signal.reason;
    }

    /** Call a listener with the value after each change, until the returned stop. */
    listen(listener: (value: Value) => void): () => void {
        const wake = () => {
            if (!this.#isClosed) {
                listener(this.#value);
            }
        };
        this.#subscribers.add(wake);

        return () => this.#subscribers.delete(wake);
    }

    /** Close the observable. */
    close(): void {
        // release the subscribers
        this.#isClosed = true;
        for (const wake of this.#subscribers) {
            wake();
        }
    }

    /** Yield the value now and the latest value after each change. */
    async *watch(signal?: AbortSignal): AsyncGenerator<Value> {
        // start before the first revision
        let revision = -1;
        const isWatching = () => !this.#isClosed && signal?.aborted !== true;
        while (isWatching()) {
            // subscribe before reading
            const pending = Promise.withResolvers<void>();
            const wake = () => pending.resolve();
            this.#subscribers.add(wake);
            signal?.addEventListener("abort", wake, { once: true });

            // yield a changed value or wait
            try {
                if (revision !== this.#revision) {
                    revision = this.#revision;
                    yield this.value;
                } else {
                    await pending.promise;
                }
            } finally {
                this.#subscribers.delete(wake);
                signal?.removeEventListener("abort", wake);
            }
        }
        signal?.throwIfAborted();
    }
}
