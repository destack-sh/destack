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
