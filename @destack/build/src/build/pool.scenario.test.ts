import { expect, refusal, test } from "@destack/test";
import { Toolchain } from "@destack/check/toolchain";
import { fileURLToPath } from "node:url";
import { CompilerPool } from "../index.ts";
import { LocalBuildStore } from "../store/local.ts";
import { testSimulation } from "../test/world.ts";

/** The package the leases take a compiler for. */
const PACKAGE = fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url));

test("refuse waiting builds when the pool closes", async () => {
    // lease the package's compiler, and wait for it with a second lease
    await using simulation = testSimulation();
    await using store = await LocalBuildStore.temporary(simulation.environment("test"));
    const compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<string>();
    const running = compilers.use(PACKAGE, async () => {
        started.resolve();

        return await finish.promise;
    });
    const waiting = refusal(compilers.use(PACKAGE, async () => "served"));
    await started.promise;

    // close the pool while the first lease still runs
    const closing = compilers[Symbol.asyncDispose]();
    const closed = ["INTERNAL_SERVER_ERROR", "INVARIANT_BROKEN", "compiler pool is closed"];
    expect(await waiting).toEqual(closed);

    // let the first lease finish, then refuse a later one
    finish.resolve("finished");
    await closing;
    expect([await running, await refusal(compilers.use(PACKAGE, async () => "served"))]).toEqual([
        "finished",
        closed,
    ]);
});
