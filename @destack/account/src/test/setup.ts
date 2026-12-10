import { TestRun } from "@destack/db/test";

/** Set up account's test run. */
export default TestRun.setup(new URL(import.meta.url));
