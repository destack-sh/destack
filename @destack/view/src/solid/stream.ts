import type { Accessor, MemoOptions } from "solid-js";
import { createSignal, onCleanup, untrack } from "solid-js";
import { createMemo } from "./memo.ts";

/** An answer of a stream: a value, or the error that ends it. */
type Answer<Value> = { readonly value: Value } | { readonly error: unknown };

/**
 * Derive a value from a stream, and open the stream again as an input changes.
 *
 * A signal stores the newest answer, as a memo over a stream drops answers while an input loads.
 */
export function createStream<Value>(
    compute: () => Value | AsyncIterable<Value>,
    options?: MemoOptions<Value>,
): Accessor<Value> {
    // open a stream for each change of its inputs
    const opened = createMemo(
        () => {
            const source = compute();

            return isStream(source) ? follow(source) : () => source;
        },
        { lazy: true },
    );

    return createMemo(() => opened()(), options);
}

/** Report whether a source answers over time. */
function isStream<Value>(source: Value | AsyncIterable<Value>): source is AsyncIterable<Value> {
    return typeof source === "object" && source !== null && Symbol.asyncIterator in source;
}

/** Follow a stream until its owner ends, and read the newest answer. */
function follow<Value>(source: AsyncIterable<Value>): () => Value | Promise<Value> {
    // store the newest answer, and wait for the first one
    const [answer, setAnswer] = createSignal<Answer<Value> | undefined>(undefined);
    const first = Promise.withResolvers<Value>();
    first.promise.catch(() => {});

    // stop the stream with its owner
    const iterator = source[Symbol.asyncIterator]();
    const stopping = new AbortController();
    onCleanup(() => {
        stopping.abort();
        iterator.return?.()?.catch(() => {});
    });

    // end the wait with the first answer, then store the answer for every later read
    const publish = async (value: Value): Promise<void> => {
        first.resolve(value);
        await first.promise;
        if (!stopping.signal.aborted) {
            setAnswer({ value });
        }
    };

    // read every answer until the stream ends or its owner goes, without following what it reads
    const read = async (): Promise<void> => {
        let isAnswered = false;
        try {
            let step = await iterator.next();
            while (!stopping.signal.aborted && step.done !== true) {
                await publish(step.value);
                isAnswered = true;
                step = await iterator.next();
            }

            // refuse a stream without an answer
            first.reject(new TypeError("stream is invalid: ended without an answer"));
        } catch (error: unknown) {
            // fail the wait for the first answer, else the answers before
            first.reject(error);
            if (isAnswered && !stopping.signal.aborted) {
                setAnswer({ error });
            }
        }
    };
    untrack(read).catch(reportError);

    return () => {
        const current = answer();
        if (current === undefined) {
            return first.promise;
        } else if ("error" in current) {
            throw current.error;
        }

        return current.value;
    };
}
