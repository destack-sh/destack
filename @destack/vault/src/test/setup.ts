import { FixtureWorld, TestRun } from "@destack/db/test";
import { BORN_SPACE, TestPackage, TestSpace, VAULT } from "@destack/machine/test";

/** Set up vault's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [
        (run) =>
            FixtureWorld.image(TestSpace.fixture(TestPackage.options([VAULT]), BORN_SPACE), run),
    ],
});
