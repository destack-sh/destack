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
        format: "destack.object.workload/6",
        oldest: 6,
        digest: "4da4bf22c00a0351918dabf1c0ce2c4abfe36aa6b7895e9c3341e9858f621efb",
    });
});
