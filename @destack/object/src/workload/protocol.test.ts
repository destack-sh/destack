import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { WORKLOAD_HEADERS, WORKLOAD_METHODS } from "./protocol.ts";
import { WORKLOAD_FORMAT } from "./start.ts";

test("digest the workload protocol beside its format", async () => {
    // describe each request and header of the protocol
    const { crypto } = testSimulation().environment("test");
    const methods = Object.entries(WORKLOAD_METHODS).map(([name, method]) => ({
        name,
        from: method.from,
        path: method.path,
        body: method.body === null ? null : toJsonShape(method.body),
        answer: method.answer === null ? null : toJsonShape(method.answer),
    }));
    const headers = Object.entries(WORKLOAD_HEADERS).map(([name, each]) => ({
        name,
        header: each.header,
        value: toJsonShape(each.value),
    }));

    // compare the digest beside the tag: a changed protocol takes a raised number and a new digest
    expect(await WORKLOAD_FORMAT.describe({ methods, headers }, crypto)).toEqual({
        format: "destack.object.workload/10",
        oldest: 10,
        digest: "d6c6037d787f987b5994d14ffb048ff7ae23d220b9ef28ec092142299b1f5cc0",
    });
});
