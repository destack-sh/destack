import { FixtureWorld, TestRun } from "@destack/db/test";
import { TestObservability } from "./observability.ts";

/** Set up observability's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(TestObservability.fixture(), run)],
});
