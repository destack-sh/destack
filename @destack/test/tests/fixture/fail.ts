import { onTestFailed, onTestFinished, test } from "../../src/runner/bun.ts";

test("fail in the body, its disposal and each hook", async () => {
    // fail in every hook
    onTestFailed(() => {
        throw new Error("failed hook");
    });
    onTestFinished(() => {
        throw new Error("first finished hook");
    });
    onTestFinished(() => {
        throw new Error("last finished hook");
    });

    // fail in the disposal after the body
    await using _resource = {
        [Symbol.asyncDispose]: () => Promise.reject(new Error("disposal")),
    };
    throw new Error("body");
});
