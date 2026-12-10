import { TestRun } from "@destack/db/test";

/** Set up notification's test run. */
export default TestRun.setup(new URL(import.meta.url));
