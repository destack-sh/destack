import { FixtureWorld, TestRun } from "@destack/db/test";
import { TestFinance } from "./finance.ts";

/** Set up finance's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(TestFinance.fixture(), run)],
});
