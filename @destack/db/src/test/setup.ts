import { TestRun } from "./run.ts";

/** Set up db's test run. */
export default TestRun.setup(new URL(import.meta.url));
