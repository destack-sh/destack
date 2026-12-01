import { TestDatabase } from "@destack/db/test";

/** Set up observability's test run. */
export default TestDatabase.setup(new URL(import.meta.url));
