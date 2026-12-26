import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { SimulatedClock } from "@destack/environment/simulation";
import { schema, Uuid } from "@destack/schema";
import { expect, onTestFinished, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { TestDatabase } from "../test/database.ts";
import { environmentOn } from "../test/environment.ts";
import { PostgresPool } from "./pool.ts";

/** The rows of two transactions, each with its backend's identifier. */
const Backends = schema.tuple([
    schema.array(schema.array(schema.int())),
    schema.array(schema.array(schema.int())),
]);

/** Test against PostgreSQL alone, as the file tests its own pool. */
const onPostgresql = testOn("postgresql");

onPostgresql(
    "share a connection in a request of a Durable Object, and close it after",
    async () => {
        // count the connections the object's pool has open, by their application name
        const worker = await start();
        const world = environmentOn(new SimulatedClock(Date.UTC(2026, 0, 1)));
        const direct = new PostgresPool(TestDatabase.address(), testHost(), { connections: 1 });
        onTestFinished(() => direct.end());
        const name = `pool_${Uuid.v4(world.random)}`;
        const open = () =>
            direct.run(world, async (sql) => {
                const rows =
                    await sql`SELECT pid FROM pg_stat_activity WHERE application_name = ${name}`;

                return rows.length;
            });

        // read the backends of each request's transactions, nothing left open for the server to close
        const backends: number[] = [];
        for (let request = 0; request < 3; request += 1) {
            const response = await worker.dispatchFetch(`https://pool.test/?name=${name}`);
            const [first, second] = Backends.parse(await response.json());
            expect(second).toEqual(first);
            backends.push(...first.flat());
            await expect.poll(open).toBe(0);
        }

        // expect a backend of its own for each request
        expect(new Set(backends).size).toBe(3);
    },
);

/** Run the pool in the Workers runtime with a Hyperdrive, disposed after the test. */
async function start(): Promise<Miniflare> {
    // bundle the Worker with the driver's build for the Workers runtime
    const bundle = await rolldown({
        input: fileURLToPath(new URL("./test/worker.ts", import.meta.url)),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        external: [/^node:/u, /^cloudflare:/u],
        plugins: [
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm" });
    const [chunk] = output;

    // run it with the tests' server behind Hyperdrive, which requires a password
    const address = new URL(TestDatabase.address());
    address.password ||= "local";
    const worker = new Miniflare({
        modules: true,
        script: chunk.code,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: { POOL: "PoolObject" },
        hyperdrives: { DATABASE: address.href },
    });
    onTestFinished(() => worker.dispose());

    return worker;
}
