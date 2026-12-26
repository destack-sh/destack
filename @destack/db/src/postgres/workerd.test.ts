import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { SimulatedClock } from "@destack/environment/simulation";
import { Uuid } from "@destack/schema";
import { expect, onTestFinished, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { TestDatabase } from "../test/database.ts";
import { environmentOn } from "../test/environment.ts";
import { PostgresPool } from "./pool.ts";

/** Test against PostgreSQL alone, as the file tests its own pool. */
const onPostgresql = testOn("postgresql");

onPostgresql("leave no connection open between the requests of a Durable Object", async () => {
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

    // expect each request answered, and nothing left open for the server to close
    for (let request = 0; request < 3; request += 1) {
        const response = await worker.dispatchFetch(`https://pool.test/?name=${name}`);
        expect(await response.json()).toEqual([[2]]);
        await expect.poll(open).toBe(0);
    }
});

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
