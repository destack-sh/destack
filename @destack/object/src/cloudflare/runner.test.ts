import { WorkloadPath } from "@destack/package";
import { testSimulation } from "../test/index.ts";
import { expect, test } from "@destack/test";
import { DurableObjectRunner } from "./runner.ts";
import { Failure } from "@destack/error";
import { defineWorkload } from "../workload/workload.ts";

/** Host a workload in an object whose stored start is stale, recording its storage calls. */
function host(): { readonly object: DurableObjectRunner; readonly storage: string[] } {
    const storage: string[] = [];
    const object = new DurableObjectRunner(
        {
            storage: {
                sql: {
                    exec: () => {
                        throw new TypeError("the test object runs no statement");
                    },
                    databaseSize: 0,
                },
                transaction: (closure) => closure(),
                deleteAll: async () => undefined,
                get: async (key) => {
                    storage.push(`get ${key}`);

                    return { start: "stale" };
                },
                put: async () => undefined,
                delete: async (key) => {
                    storage.push(`delete ${key}`);

                    return true;
                },
            },
        },
        {
            PARTITION: {
                fetch: async () => new Response(null, { status: 401 }),
            },
        },
        {
            workload: defineWorkload(
                { name: "main", start: async () => ({ packages: [] }) },
                import.meta.destack,
            ),
            resources: {},
            remote: () => {
                throw new TypeError("the test workload reaches no remote");
            },
            environment: testSimulation().environment("test"),
        },
    );

    return { object, storage };
}

test("forget failed starts", async () => {
    // refuse both requests as no workload running, resuming the stored start once
    const { object, storage } = host();
    const serve = async () => {
        const served = await object.fetch(new Request("https://workload.test/served"));

        return [served.status, (await Failure.read(served)).reason];
    };
    expect([await serve(), await serve(), storage]).toEqual([
        [503, "WORKLOAD_UNAVAILABLE"],
        [503, "WORKLOAD_UNAVAILABLE"],
        ["get start", "delete start"],
    ]);
});

test("stop without resuming", async () => {
    // forget the stored start of an evicted object, which its host replaces or ends
    const { object, storage } = host();
    const stopped = await object.fetch(new Request(`https://workload.test${WorkloadPath.stop}`));
    expect([stopped.status, storage]).toEqual([200, ["delete start"]]);
});
