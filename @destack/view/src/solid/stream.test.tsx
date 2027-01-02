import { present } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { Errored, OBSERVE, Show } from "solid-js";
import { attribution } from "solid-js/attribution";
import { render } from "../test/index.ts";
import { Loading } from "./loading.ts";
import { createEffect, createMemo, createSignal, createStream, flush } from "./reactive.ts";

/** A stream that a test answers by hand. */
class Source<Value> implements AsyncIterable<Value> {
    /** Whether the reader stopped it. */
    isStopped = false;

    /** The reader's wait for the next answer. */
    #next = Promise.withResolvers<IteratorResult<Value>>();

    /** Answer with a value. */
    async answer(value: Value): Promise<void> {
        const { resolve } = this.#next;
        this.#next = Promise.withResolvers();
        resolve({ done: false, value });
        await settle();
    }

    /** End with an error. */
    async fail(error: Error): Promise<void> {
        this.#next.reject(error);
        await settle();
    }

    /** End without another answer. */
    async end(): Promise<void> {
        this.#next.resolve({ done: true, value: undefined });
        await settle();
    }

    /** Give each answer until the reader stops. */
    [Symbol.asyncIterator](): AsyncIterator<Value> {
        return {
            next: async () => await this.#next.promise,
            return: async () => {
                this.isStopped = true;

                return await Promise.resolve({ done: true, value: undefined });
            },
        };
    }
}

/** Run what waits, then the updates it causes. */
async function settle(): Promise<void> {
    for (let turn = 0; turn < 20; turn += 1) {
        await Promise.resolve();
    }
    flush();
}

test("read each answer of a stream", async () => {
    const source = new Source<string>();
    const { container } = render(() => {
        const value = createStream(() => source);

        return <Loading fallback="loading">{value()}</Loading>;
    });
    const seen = [container.textContent];
    for (const answer of ["first", "second", "third"]) {
        await source.answer(answer);
        seen.push(container.textContent);
    }
    expect(seen).toEqual(["loading", "first", "second", "third"]);
});

test("land the first answer of a stream", async () => {
    const source = new Source<string>();
    const outcomes: string[] = [];
    const hold = attribution.enable({ log: false });
    const { records } = present(OBSERVE, "the records of the development build");
    const stop = records.subscribe("flight", ({ outcome }) => void outcomes.push(outcome));
    const { container } = render(() => {
        const value = createStream(() => source);

        return <Loading fallback="loading">{value()}</Loading>;
    });
    await source.answer("first");
    await source.answer("second");
    stop();
    hold();
    expect([container.textContent, outcomes]).toEqual(["second", ["landed"]]);
});

test("read the newest answer after an input loads", async () => {
    const source = new Source<string>();
    const loading = Promise.withResolvers<number>();
    const [isWaiting, setWaiting] = createSignal(false);
    const { container } = render(() => {
        const loaded = createMemo(() => loading.promise);
        const input = createMemo(() => (isWaiting() && loaded() === 0 ? "other" : "same"));
        const value = createStream(() => {
            input();

            return source;
        });

        return <Loading fallback="loading">{value()}</Loading>;
    });

    // let the input load before the first answer, and end with the same value after the last one
    await settle();
    setWaiting(true);
    await settle();
    await source.answer("first");
    await source.answer("second");
    loading.resolve(1);
    await settle();
    expect(container.textContent).toBe("second");
});

test("stop a stream as its input changes, and as its reader goes", async () => {
    const sources = [new Source<string>(), new Source<string>()] as const;
    const [turn, setTurn] = createSignal<0 | 1>(0);
    const [isShown, setShown] = createSignal(true);
    const { container } = render(() => {
        const value = createStream(() => sources[turn()], { lazy: true });

        return (
            <Loading fallback="loading">
                <Show when={isShown()}>{value()}</Show>
            </Loading>
        );
    });
    const stopped = () => sources.map(({ isStopped }) => isStopped);

    // show the last answer until the second stream answers
    await sources[0].answer("first");
    setTurn(1);
    await settle();
    await sources[1].answer("second");
    expect([container.textContent, stopped()]).toEqual(["second", [true, false]]);

    // stop the second with its reader
    setShown(false);
    await settle();
    expect([container.textContent, stopped()]).toEqual(["", [true, true]]);
});

test("throw the error that ends a stream", async () => {
    const source = new Source<string>();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(() => {
        const value = createStream(() => source);

        return (
            <Errored fallback={(thrown) => String(thrown())}>
                <Loading fallback="loading">{value()}</Loading>
            </Errored>
        );
    });
    await source.answer("first");
    await source.fail(new Error("the stream broke"));
    expect(container.textContent).toBe("Error: the stream broke");
    errors.mockRestore();
});

test("throw a first error once, also while an input loads", async () => {
    const source = new Source<string>();
    const loading = Promise.withResolvers<number>();
    const [isWaiting, setWaiting] = createSignal(false);
    const thrown: unknown[] = [];
    render(() => {
        const loaded = createMemo(() => loading.promise);
        const input = createMemo(() => (isWaiting() && loaded() === 0 ? "other" : "same"));
        const value = createStream(() => {
            input();

            return source;
        });
        createEffect(value, { effect: () => {}, error: (error) => void thrown.push(error) });

        return null;
    });
    setWaiting(true);
    await settle();
    const error = new Error("the stream broke");
    await source.fail(error);
    loading.resolve(1);
    await settle();
    expect(thrown).toEqual([error]);
});

test("open a stream once whatever its first step reads", async () => {
    let opened = 0;
    const [count, setCount] = createSignal(0);
    const { container } = render(() => {
        const value = createStream(async function* () {
            opened += 1;
            yield `read ${count()}`;
        });

        return <Loading fallback="loading">{value()}</Loading>;
    });
    await settle();
    setCount(1);
    await settle();
    expect({ opened, text: container.textContent }).toEqual({ opened: 1, text: "read 0" });
});

test("throw for a stream that ends without an answer", async () => {
    const source = new Source<string>();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(() => {
        const value = createStream(() => source);

        return (
            <Errored fallback={(thrown) => String(thrown())}>
                <Loading fallback="loading">{value()}</Loading>
            </Errored>
        );
    });
    await source.end();
    expect(container.textContent).toBe("TypeError: stream is invalid: ended without an answer");
    errors.mockRestore();
});
