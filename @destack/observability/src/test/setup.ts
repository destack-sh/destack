import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { TestObservability } from "./observability.ts";

/** Set up observability's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestSpace.image(TestObservability.fixture(), run)],
});
