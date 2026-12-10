import { TestRun } from "@destack/db/test";

/** Set up social's test run. */
export default TestRun.setup(new URL(import.meta.url));
