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
        format: "destack.object.workload/4",
        oldest: 4,
        digest: "243d7052ae4c895e0610f1418dd2a3e1e85d93599a67a3315ee302f10fe9eacb",
    });
});
