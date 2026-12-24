import { expect, test } from "@destack/test";
import { Observable } from "./observable.ts";

test("call a listener after each change until stopped", () => {
    // listen, change twice, stop, change again, then listen across a close
    const observable = new Observable(1);
    const heard: number[] = [];
    const stop = observable.listen((value) => heard.push(value));
    observable.set(2);
    observable.set(3);
    stop();
    observable.set(4);
    observable.listen((value) => heard.push(value));
    observable.close();

    // expect the two changes alone
    expect(heard).toEqual([2, 3]);
});

test("end each stream once the reader of the latest values stops", async () => {
    // yield from two streams that record their end
    const ended: string[] = [];
    const stream = async function* (name: string) {
        try {
            yield `${name}-1`;
            yield `${name}-2`;
        } finally {
            ended.push(name);
        }
    };

    // stop at the first values
    for await (const values of Observable.latest(["one", "two"].map(stream), (each) => each)) {
        expect(values).toEqual(["one-1", "two-1"]);
        break;
    }
    await expect.poll(() => ended.toSorted()).toEqual(["one", "two"]);
});
